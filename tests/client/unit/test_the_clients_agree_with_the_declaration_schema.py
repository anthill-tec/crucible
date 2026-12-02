"""The clients and the declaration schema agree: every client's declaration
check is driven with entries generated from
`clients/crucible-declaration.schema.json`, and does what the schema says.

  - every allowed value is accepted (a sample for a pattern or an open codec
    name), every refused field and wrong value is refused, every cross-field
    rule holds, and an unlisted field is accepted: a cross product of each
    field absent, at each allowed value and at each wrong value, with each
    refused field and one unlisted field added, is judged by the schema and
    by the client, and the two verdicts must match on every entry;
  - every shape and parse rule holds;
  - rust, arduino and maven SKIP each other stack's complete valid entry
    (every reserved framework, `go-test` included), deciding the skip on
    `framework` before any other field, so a maven entry carrying `console`
    is skipped by rust, not refused;
  - an entry with no `framework` is rust's: rust reads it, arduino and maven
    refuse it;
  - bun refuses a non-bun framework, and bun's key rules hold (any script
    name; the gate's `test:<tier>` rule; the `"test": true` marker);
  - the board-listed codecs are checked against a stub health that lists,
    and one that omits, a sample codec;
  - the stack tables: `[bun] package_dir` (a directory holding
    `package.json`) and `[python] runner` (with `probe=False`);
  - eda, through the vocabulary that states it (a list of paths, a path that
    exists with an optional `::<node id>`, an executable file, a key's tiers
    and label, an entry-level `frameworkless`): every tier in both key forms
    and every valid `paths` shape is accepted, every refused shape is refused,
    a frameworkless entry and an entry that is not a table are skipped, every
    other stack's complete entry is skipped, `[eda] python` names an
    executable file, and an absolute path inside the project, generated for
    `paths` and `python`, is judged by the fixture it names; and rust,
    arduino and maven skip a complete eda entry
    beside their own, refusing nothing in it;
  - eda's second framework, `eda-gate`, through the vocabulary that states
    it (a `when` rule carrying `requires`, `excludes` and `refused` for one
    framework value, and a path naming an existing `.py` file): a complete
    entry (`script` and `stream`) is read, relative or absolute; a missing or
    wrong `script`, a missing or wrong `stream`, and `paths`, `junit`,
    `console` or `coverage` beside `eda-gate` are refused naming the field;
    `script` or `stream` beside `eda-pytest` is refused; and rust, arduino and
    maven skip a complete `eda-gate` entry beside their own;
  - eda's own tables, through the forms that state them (a sub-table under
    `tables`, a capability `map`, the agreement `named_by`, a `retired`
    field and a `closed` table): each trait the map lists is read beside the
    tool table it names, and an unlisted capability or tool is refused
    naming the vocabulary; `[eda.skidl] scripts` takes each generated list,
    relative or absolute, and refuses a non-list, an empty list, a
    non-string item, a missing path, a directory and a file that is not
    `.py`, naming `[eda.skidl] scripts` and the file; a trait with no tool
    table, and a tool table with no trait, are refused naming the key or the
    trait to add; `[eda] erc` is refused naming `[eda.skidl] scripts` and
    `netlist = "skidl"`; `[eda]`, `[eda.traits]` and `[eda.skidl]` refuse a
    key they do not list, naming the keys they accept; `[eda] python` and
    the eda entries are read beside them as before;
  - eda's Perfboard Studio boards, `[[eda.perfboard.boards]]`, an array of
    tables named by `layout = "perfboard"`, through the vocabulary that
    states it (an `array` sub-table, a path naming a `.perf` file, a path
    naming a directory that may not exist yet, a positive number): a
    complete board (`document`, `results`, `height_limit_mm`, `netlist`) is
    read as one `module/layout/<document stem>` entry of framework
    `eda-perfboard`, the document relative or absolute, the results directory
    absent or an existing directory inside or outside the project, the
    height limit present or not, the netlist (a `.net` file) relative,
    absolute or absent; a board missing `document` or `results`, a document
    that is missing, a directory or not `.perf`, a results naming an
    existing file inside or outside the project, a zero, negative, infinite,
    NaN or non-numeric `height_limit_mm`, and a netlist that is missing, a
    directory, not `.net` or not a string are refused naming
    `[[eda.perfboard.boards]]` and the field; `document`, `results`,
    `height_limit_mm` or `netlist` beside `eda-pytest` or `eda-gate` is
    refused;
  - eda's ngspice decks, `[[eda.ngspice.decks]]`, an array of tables named
    by `sim = "ngspice"`, through the vocabulary that states it (an `array`
    sub-table with `table_fields`, a path naming a `.cir` file, a mapping of
    names to bounds written as a sub-table of its element, a bounds table, a
    finite number of any sign): each generated deck, relative or absolute,
    with each generated `meas` (none, empty, one side, both sides, negative,
    integer, `min` = `max`) is read as one `integration/sim/<deck stem>`
    entry of framework `eda-ngspice`; a deck that is missing, a directory or
    not `.cir`, and each wrong `meas` (a bound with neither side, a boolean,
    an infinity, NaN, `min` > `max` or an unlisted key; a name `runs` in any
    case, holding whitespace or `=`, or equal to another once lowercased)
    are refused naming the decks' table; `[eda.ngspice] env` takes each
    generated mapping and refuses each wrong one naming `[eda.ngspice] env`;
    `[eda.ngspice]` itself refuses a key it does not list naming `decks` and
    `env`; the agreement holds both ways; two decks sharing a stem, and a
    deck key equal to a `[targets]` key, are refused naming both; and the
    vocabulary a refusal names ends `drc (kicad), sim (ngspice)`;
  - the retired framework `eda-perfboard`: a `[targets.*]` entry naming it
    is refused naming `[[eda.perfboard.boards]]` and `layout = "perfboard"`,
    and rust, arduino and maven still skip it beside their own, as it stays
    reserved for eda.

No board is touched. The seams are a temporary project dir holding
`crucible.toml` or `package.json`, and the clients' own checks, loaded by file
path: bun `_read_target_entry`, `_declared_target`, `_marked_test_script`,
`_off_template_target`, `_refuse_old_keys`, `_resolve_package_dir`,
`_target_board_refusal`; rust `_targets_refusal`; arduino `_declared_key`,
`_declared_entry`; maven `_declared_entry`, `_check_console_declaration`;
python `_declared_runner`, `_resolve_runner`; eda `_read_declaration`,
`_resolve_python`, `_entry_tiers`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_the_clients_agree_with_the_declaration_schema
"""

import os
import re
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
)
from tests.client.declaration_schema_harness import (
    ACCEPTED,
    FIXTURE_CIR,
    FIXTURE_DIR,
    FIXTURE_EXECUTABLE,
    FIXTURE_FILE,
    FIXTURE_KICAD_PCB,
    FIXTURE_KICAD_SCH,
    FIXTURE_NET,
    FIXTURE_NODE,
    FIXTURE_PERF,
    FIXTURE_RESULTS,
    LITERAL_ENV_VALUES,
    MISSING_PATH,
    NOT_A_PATH,
    PERFBOARD_DOCUMENT,
    READER_KEYS,
    REFUSED,
    SAMPLE_CODEC,
    SAMPLE_ENV_NAME,
    SAMPLE_ENV_VALUE,
    SAMPLE_LABEL,
    SAMPLE_MEAS_NAMES,
    SKIPPED,
    TARGETS_READERS,
    UNDECLARED,
    UNLISTED_FIELD,
    UNLISTED_KEY,
    UNPARSEABLE_TOML,
    WRONG_ENV_NAMES,
    WRONG_ENV_VALUES,
    WRONG_NUMBERS,
    WRONG_VALUE,
    accepted_keys,
    array_words,
    candidate_entries,
    capability_map,
    client,
    complete_element,
    complete_entries,
    complete_table,
    complete_value,
    declaration_refused,
    declare_words,
    entry_verdict,
    load_schema,
    map_samples,
    map_wrong,
    named_tables,
    new_project,
    no_python_args,
    one_of_fields,
    other_frameworks,
    protected_name,
    protected_sample,
    reader_verdict,
    required_fields,
    retired_fields,
    retired_frameworks,
    sample_keys,
    sample_values,
    schema_verdict,
    stack_table_toml,
    sub_tables,
    table_fields,
    table_keys,
    table_words,
    toml_value,
    trait_words,
    value_ok,
    vocabulary_words,
    when_forbidden,
    write_package,
    write_path_fixture,
    write_targets_entries,
    write_targets_toml,
    write_toml,
    wrong_keys,
    wrong_values,
)

# What a `[targets]` reader's own check answers for an entry it skips: rust
# reports no refusal (the run goes on undeclared), arduino and maven report the
# key undeclared, and eda's declaration holds no entry under the key.
SKIP_OUTCOME = {"rust": ACCEPTED, "arduino": UNDECLARED, "maven": UNDECLARED,
                "eda": UNDECLARED}

# The readers that judge the entry under one key, and refuse an entry that is
# not a table: eda reads every entry of the file at once, and skips one that
# is not a table (its own tests below).
PER_KEY_READERS = ("rust", "arduino", "maven")

# The key eda's entry sits under beside another reader's own entry.
EDA_BESIDE_KEY = f"integration/{SAMPLE_LABEL}"

# eda's three frameworks, in the order the schema reserves them: the two a
# `[targets]` entry may name, and the retired `eda-perfboard`, which stays
# reserved so every other reader skips it.
EDA_FRAMEWORKS = ["eda-pytest", "eda-gate", "eda-perfboard"]
EDA_TARGET_FRAMEWORKS = ["eda-pytest", "eda-gate"]
RETIRED_PERFBOARD = "eda-perfboard"
# The one stream an `eda-gate` entry declares, as arduino's declared stream.
GATE_STREAM = {"codec": "crucible-events", "path": "env:CRUCIBLE_STREAM"}
# The complete `eda-gate` entry the schema generates: a `.py` script that
# exists in the path fixture, and the stream.
GATE_ENTRY = {"framework": "eda-gate", "script": FIXTURE_FILE, "stream": GATE_STREAM}
# The retired `eda-perfboard` `[targets]` entry as it was declared: the path
# fixture's `.perf` document, a results directory the fixture never lays
# down, and a height limit.
PERFBOARD_ENTRY = {"framework": RETIRED_PERFBOARD, "document": FIXTURE_PERF,
                   "results": FIXTURE_RESULTS, "height_limit_mm": 20}
# The fields a board takes, each at a valid value: a complete board.
PERFBOARD_FIELDS = {"document": FIXTURE_PERF, "results": FIXTURE_RESULTS,
                    "height_limit_mm": 20, "netlist": FIXTURE_NET}
# How crucible.toml writes one board, and the entry key a board over the
# path fixture's `layout/led_board.perf` declares.
BOARDS = "[[eda.perfboard.boards]]"
BOARD_KEY = "module/layout/led_board"
# How crucible.toml writes one deck, the entry a deck over the path fixture's
# `sim/rc.cir` declares, and the framework every deck runs under.
DECKS = "[[eda.ngspice.decks]]"
DECK_KEY = "integration/sim/rc"
NGSPICE_FRAMEWORK = "eda-ngspice"
# The vocabulary a refusal names, `sim (ngspice)` after `drc (kicad)`.
VOCABULARY_WITH_SIM = "netlist (skidl), layout (perfboard), drc (kicad), sim (ngspice)"
# Each array of tables a trait names: the element field whose file stem
# keys its entry, the key's tier/label prefix, and the entry's framework.
ARRAY_ENTRIES = {"perfboard": ("document", "module/layout/", RETIRED_PERFBOARD),
                 "ngspice": ("deck", "integration/sim/", NGSPICE_FRAMEWORK)}

_CLIENT_ENV = ("BUN_CRUCIBLE_PACKAGE_DIR", "BUN_CRUCIBLE_PROJECT_DIR",
               "MVN_CRUCIBLE_PROJECT_DIR", "PY_CRUCIBLE_PYTHON",
               "GO_CRUCIBLE_MODULE_DIR", "GO_CRUCIBLE_PROJECT_DIR",
               "EDA_CRUCIBLE_PROJECT_DIR", "EDA_CRUCIBLE_PYTHON")


def _short(value, limit=120):
    text = repr(value)
    return text if len(text) <= limit else text[:limit] + "..."


class _AgreementCase(unittest.TestCase):

    def setUp(self):
        self.schema = load_schema(self)
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        for name in _CLIENT_ENV:
            os.environ.pop(name, None)

    def entry_desc(self, stack):
        self.assertIn(stack, sorted(self.schema.get("stacks", {})),
                      f"the declaration schema names no {stack} stack")
        return self.schema["stacks"][stack]["entry"]

    def assert_verdicts_match(self, stack):
        """Every generated entry: the client's verdict is the schema's (a
        schema skip is the reader's skip outcome)."""
        project = new_project(self)
        skips = self.entry_desc(stack).get("frameworkless") == SKIPPED
        candidates = candidate_entries(self.schema, stack, project)
        mismatches, verdicts = [], {ACCEPTED: 0, REFUSED: 0}
        for entry in candidates:
            expected = schema_verdict(self.schema, stack, entry)
            if expected == SKIPPED:
                expected = SKIP_OUTCOME.get(stack, SKIPPED)
            actual = entry_verdict(stack, project, entry)
            verdicts[actual] = verdicts.get(actual, 0) + 1
            if actual != expected:
                mismatches.append((entry, expected, actual))
        shown = "; ".join(f"{_short(e)} schema={x} client={a}" for e, x, a in mismatches[:4])
        self.assertEqual(len(mismatches), 0,
                         f"{len(mismatches)} of {len(candidates)} {stack} entries "
                         f"disagree, e.g. {shown}")
        # Bound: the cross product exercises both outcomes and nothing else.
        self.assertGreater(verdicts[ACCEPTED], 0)
        self.assertGreater(verdicts[REFUSED], 0)
        outcomes = {ACCEPTED, REFUSED}
        if skips:
            outcomes.add(SKIP_OUTCOME[stack])
            self.assertGreater(verdicts.get(SKIP_OUTCOME[stack], 0), 0)
        self.assertEqual(set(verdicts), outcomes)
        return candidates

    def assert_every_allowed_value_is_accepted(self, stack, candidates):
        project = new_project(self)
        for name, fdesc in self.entry_desc(stack)["fields"].items():
            for value in sample_values(fdesc):
                with self.subTest(stack=stack, field=name, value=value):
                    accepted = [c for c in candidates if isinstance(c, dict)
                                and c.get(name, object()) == value
                                and schema_verdict(self.schema, stack, c) == ACCEPTED]
                    self.assertTrue(accepted, f"no accepted {stack} entry carries "
                                              f"{name} = {value!r}")
                    self.assertEqual(entry_verdict(stack, project, accepted[0]), ACCEPTED)

    def assert_refused_fields_and_unlisted_field(self, stack):
        project = new_project(self)
        for entry in complete_entries(self.schema, stack)[:1]:
            for field in self.entry_desc(stack)["refused"]:
                with self.subTest(stack=stack, refused=field):
                    self.assertEqual(entry_verdict(stack, project, {**entry, field: "flag"}),
                                     REFUSED)
            with self.subTest(stack=stack, unlisted=UNLISTED_FIELD):
                self.assertIs(self.entry_desc(stack)["open"], True)
                self.assertEqual(entry_verdict(stack, project,
                                               {**entry, UNLISTED_FIELD: "kept"}), ACCEPTED)


class EveryGeneratedEntryGetsTheSchemasVerdictTest(_AgreementCase):

    def test_bun_entries_match_the_schema_across_every_field_and_cross_field_rule(self):
        candidates = self.assert_verdicts_match("bun")
        self.assert_every_allowed_value_is_accepted("bun", candidates)
        self.assert_refused_fields_and_unlisted_field("bun")

    def test_rust_entries_match_the_schema(self):
        candidates = self.assert_verdicts_match("rust")
        self.assert_every_allowed_value_is_accepted("rust", candidates)
        self.assert_refused_fields_and_unlisted_field("rust")

    def test_arduino_entries_match_the_schema(self):
        candidates = self.assert_verdicts_match("arduino")
        self.assert_every_allowed_value_is_accepted("arduino", candidates)
        self.assert_refused_fields_and_unlisted_field("arduino")

    def test_maven_entries_match_the_schema(self):
        candidates = self.assert_verdicts_match("maven")
        self.assert_every_allowed_value_is_accepted("maven", candidates)
        self.assert_refused_fields_and_unlisted_field("maven")

    def test_eda_entries_match_the_schema_through_its_list_and_path_forms(self):
        candidates = self.assert_verdicts_match("eda")
        self.assert_every_allowed_value_is_accepted("eda", candidates)
        self.assert_refused_fields_and_unlisted_field("eda")


class EveryStreamTableKeepsAnUnlistedSubfieldTest(_AgreementCase):
    """An unlisted `stream` subfield is kept by every client that reads a
    `stream` table, and the generated entries carry one."""

    STREAM_STACKS = ("bun", "rust", "arduino")

    def stream_entries(self, stack, unlisted):
        return [c for c in candidate_entries(self.schema, stack)
                if isinstance(c, dict) and isinstance(c.get("stream"), dict)
                and (UNLISTED_FIELD in c["stream"]) is unlisted]

    def test_the_generated_entries_carry_an_unlisted_stream_subfield(self):
        for stack in self.STREAM_STACKS:
            with self.subTest(stack=stack):
                carrying = self.stream_entries(stack, True)
                self.assertTrue(carrying, f"no generated {stack} entry carries an "
                                          f"unlisted `stream` subfield")
                self.assertTrue(all(c["stream"][UNLISTED_FIELD] == "kept" for c in carrying))
                self.assertTrue(any(schema_verdict(self.schema, stack, c) == ACCEPTED
                                    for c in carrying))

    def test_every_stream_reader_accepts_a_complete_stream_with_an_unlisted_subfield(self):
        project = new_project(self)
        for stack in self.STREAM_STACKS:
            for entry in complete_entries(self.schema, stack):
                if not isinstance(entry.get("stream"), dict):
                    continue
                extended = {**entry, "stream": {**entry["stream"], UNLISTED_FIELD: "kept"}}
                with self.subTest(stack=stack, entry=_short(extended)):
                    self.assertEqual(schema_verdict(self.schema, stack, extended), ACCEPTED)
                    self.assertEqual(entry_verdict(stack, project, extended), ACCEPTED)

    def test_an_unlisted_subfield_does_not_excuse_a_wrong_stream_value(self):
        project = new_project(self)
        for stack in self.STREAM_STACKS:
            entry = next(e for e in complete_entries(self.schema, stack)
                         if isinstance(e.get("stream"), dict))
            wrong = {**entry, "stream": {**entry["stream"], "path": "env:OTHER_STREAM",
                                         UNLISTED_FIELD: "kept"}}
            with self.subTest(stack=stack):
                self.assertEqual(schema_verdict(self.schema, stack, wrong), REFUSED)
                self.assertEqual(entry_verdict(stack, project, wrong), REFUSED)


class BunsCrossFieldRulesHoldTest(_AgreementCase):
    """Each rule the schema states for bun, driven on its edge."""

    def verdict(self, entry):
        return entry_verdict("bun", None, entry)

    def test_an_entry_with_both_stream_and_junit_or_neither_is_refused(self):
        stream = {"codec": SAMPLE_CODEC, "path": "env:CRUCIBLE_STREAM"}
        self.assertEqual(self.verdict({"framework": "vitest", "stream": stream}), ACCEPTED)
        self.assertEqual(self.verdict({"framework": "vitest", "junit": "flag"}), ACCEPTED)
        self.assertEqual(self.verdict({"framework": "vitest", "stream": stream,
                                       "junit": "flag"}), REFUSED)
        self.assertEqual(self.verdict({"framework": "vitest"}), REFUSED)
        for entry in ({"framework": "vitest", "stream": stream, "junit": "flag"},
                      {"framework": "vitest"}):
            self.assertEqual(schema_verdict(self.schema, "bun", entry), REFUSED)

    def test_console_is_refused_on_a_stream_entry(self):
        entry = {"framework": "vitest", "console": SAMPLE_CODEC,
                 "stream": {"codec": SAMPLE_CODEC, "path": "env:CRUCIBLE_STREAM"}}
        self.assertEqual(self.verdict(entry), REFUSED)
        self.assertEqual(schema_verdict(self.schema, "bun", entry), REFUSED)

    def test_bun_console_is_refused_beside_any_framework_but_bun_test(self):
        for framework in self.entry_desc("bun")["fields"]["framework"]["values"]:
            entry = {"framework": framework, "junit": "flag", "console": "bun-console"}
            expected = ACCEPTED if framework == "bun-test" else REFUSED
            with self.subTest(framework=framework):
                self.assertEqual(self.verdict(entry), expected)
                self.assertEqual(schema_verdict(self.schema, "bun", entry), expected)

    def test_coverage_is_refused_off_a_junit_flag_bun_test_entry(self):
        cases = {("bun-test", "flag"): ACCEPTED, ("vitest", "flag"): REFUSED,
                 ("bun-test", "env:JUNIT_OUT"): REFUSED}
        for (framework, junit), expected in cases.items():
            entry = {"framework": framework, "junit": junit, "coverage": "lcov"}
            with self.subTest(framework=framework, junit=junit):
                self.assertEqual(self.verdict(entry), expected)
                self.assertEqual(schema_verdict(self.schema, "bun", entry), expected)

    def test_a_stream_path_other_than_the_stream_variable_is_refused(self):
        entry = {"framework": "playwright",
                 "stream": {"codec": SAMPLE_CODEC, "path": "env:OTHER_STREAM"}}
        self.assertEqual(self.verdict(entry), REFUSED)
        self.assertEqual(schema_verdict(self.schema, "bun", entry), REFUSED)


class TheTargetsReadersSkipEveryOtherStacksCompleteEntryTest(_AgreementCase):
    """Rust, arduino and maven skip an entry naming another stack's reserved
    framework, decided on `framework` before any other field is checked."""

    def other_stacks_entries(self, reader):
        """Each other stack's complete valid entries, by framework: generated
        from that stack's descriptor where it has a `[targets]` entry; for a
        framework with none (python's, `go-test`), the bare framework and the
        framework beside every field the reader refuses. A framework its
        owner has retired (eda's `eda-perfboard`) is no longer generated, so
        it is the bare framework and the retired entry as it was declared."""
        refused = dict.fromkeys(self.entry_desc(reader)["refused"], "flag")
        for owner, frameworks in self.schema["reserved_frameworks"].items():
            if owner == reader:
                continue
            owner_desc = self.schema["stacks"].get(owner, {}).get("entry")
            retired = retired_frameworks(owner_desc)
            for framework in frameworks:
                if framework in retired:
                    old = PERFBOARD_ENTRY if framework == RETIRED_PERFBOARD else {}
                    entries = [{"framework": framework}, {**old, "framework": framework}]
                elif owner_desc is not None:
                    entries = complete_entries(self.schema, owner, framework)
                else:
                    entries = [{"framework": framework}, {"framework": framework, **refused}]
                yield owner, framework, entries

    def assert_skips(self, reader):
        project = new_project(self)
        seen = set()
        for owner, framework, entries in self.other_stacks_entries(reader):
            self.assertTrue(entries, f"no complete {owner} entry for {framework}")
            for entry in entries:
                with self.subTest(reader=reader, owner=owner, entry=_short(entry)):
                    self.assertEqual(schema_verdict(self.schema, reader, entry), SKIPPED)
                    self.assertEqual(entry_verdict(reader, project, entry),
                                     SKIP_OUTCOME[reader])
            seen.add(framework)
        self.assertEqual(seen, other_frameworks(self.schema, reader))
        self.assertIn("go-test", seen)

    def test_rust_skips_every_other_stacks_complete_entry(self):
        self.assert_skips("rust")

    def test_arduino_skips_every_other_stacks_complete_entry(self):
        self.assert_skips("arduino")

    def test_maven_skips_every_other_stacks_complete_entry(self):
        self.assert_skips("maven")

    def test_eda_skips_every_other_stacks_complete_entry(self):
        self.assert_skips("eda")

    def test_rust_arduino_and_maven_skip_a_complete_eda_entry_beside_their_own(self):
        project = new_project(self)
        self.entry_desc("eda")
        eda_entries = complete_entries(self.schema, "eda", "eda-pytest")
        self.assertEqual(len(eda_entries),
                         len(sample_values(self.entry_desc("eda")["fields"]["paths"])))
        for reader in PER_KEY_READERS:
            own = complete_entries(self.schema, reader)[0]
            for eda_entry in eda_entries:
                with self.subTest(reader=reader, eda_entry=_short(eda_entry)):
                    write_targets_entries(project, {READER_KEYS[reader]: own,
                                                    EDA_BESIDE_KEY: eda_entry})
                    self.assertEqual(schema_verdict(self.schema, reader, eda_entry), SKIPPED)
                    self.assertEqual(reader_verdict(reader, project, EDA_BESIDE_KEY),
                                     SKIP_OUTCOME[reader])
                    self.assertEqual(reader_verdict(reader, project, READER_KEYS[reader]),
                                     ACCEPTED)

    def test_rust_arduino_and_maven_skip_a_complete_eda_gate_entry_beside_their_own(self):
        project = new_project(self)
        self.entry_desc("eda")
        gate_entries = complete_entries(self.schema, "eda", "eda-gate")
        self.assertEqual(gate_entries, [GATE_ENTRY])
        for reader in PER_KEY_READERS:
            own = complete_entries(self.schema, reader)[0]
            with self.subTest(reader=reader):
                write_path_fixture(project)
                write_targets_entries(project, {READER_KEYS[reader]: own,
                                                EDA_BESIDE_KEY: GATE_ENTRY})
                self.assertEqual(schema_verdict(self.schema, reader, GATE_ENTRY), SKIPPED)
                self.assertEqual(reader_verdict(reader, project, EDA_BESIDE_KEY),
                                 SKIP_OUTCOME[reader])
                self.assertEqual(reader_verdict(reader, project, READER_KEYS[reader]),
                                 ACCEPTED)

    def test_rust_arduino_and_maven_skip_a_retired_eda_perfboard_entry_beside_their_own(self):
        project = new_project(self)
        self.assertIn(RETIRED_PERFBOARD, self.schema["reserved_frameworks"].get("eda", []),
                      "the schema no longer reserves eda-perfboard for eda")
        perfboard_entries = [{"framework": RETIRED_PERFBOARD}, PERFBOARD_ENTRY]
        for reader in PER_KEY_READERS:
            own = complete_entries(self.schema, reader)[0]
            for entry in perfboard_entries:
                with self.subTest(reader=reader, entry=_short(entry)):
                    write_path_fixture(project)
                    write_targets_entries(project, {READER_KEYS[reader]: own,
                                                    EDA_BESIDE_KEY: entry})
                    self.assertEqual(schema_verdict(self.schema, reader, entry), SKIPPED)
                    self.assertEqual(reader_verdict(reader, project, EDA_BESIDE_KEY),
                                     SKIP_OUTCOME[reader])
                    self.assertEqual(reader_verdict(reader, project, READER_KEYS[reader]),
                                     ACCEPTED)

    def test_rust_skips_a_complete_maven_entry_carrying_console_rather_than_refusing_it(self):
        project = new_project(self)
        maven_entries = complete_entries(self.schema, "maven", "surefire")
        self.assertEqual(maven_entries, [{"framework": "surefire",
                                          "console": "surefire-console"}])
        write_targets_toml(project, "e2e", maven_entries[0])
        self.assertIsNone(client("rust")._targets_refusal(project, "e2e"))

    def test_arduino_and_maven_skip_a_complete_go_test_entry(self):
        project = new_project(self)
        for reader in ("arduino", "maven"):
            refused = dict.fromkeys(self.entry_desc(reader)["refused"], "flag")
            for entry in ({"framework": "go-test"}, {"framework": "go-test", **refused}):
                with self.subTest(reader=reader, entry=entry):
                    self.assertEqual(entry_verdict(reader, project, entry), UNDECLARED)

    def test_a_reader_still_refuses_a_framework_no_stack_reserves(self):
        project = new_project(self)
        for reader in TARGETS_READERS:
            with self.subTest(reader=reader):
                self.entry_desc(reader)
                entry = {**complete_entries(self.schema, reader)[0], "framework": "cargo-test"}
                self.assertEqual(entry_verdict(reader, project, entry), REFUSED)


class EachReadersSkipSetIsTheOtherStacksReservedFrameworksTest(_AgreementCase):
    """Each `[targets]` reader's skip set holds exactly the frameworks every
    other owner reserves in the schema, `go-test` included: no framework the
    schema does not reserve (which a generated entry would never name), and
    none left out."""

    def assert_skip_set(self, reader):
        skip_set = client(reader)._OTHER_STACKS_FRAMEWORKS
        expected = other_frameworks(self.schema, reader)
        self.assertEqual(set(skip_set), expected,
                         f"{reader} skips {sorted(set(skip_set) - expected)} the schema "
                         f"does not reserve for another stack, and misses "
                         f"{sorted(expected - set(skip_set))}")
        self.assertEqual(len(skip_set), len(set(skip_set)), f"{reader} repeats a framework")
        self.assertIn("go-test", skip_set)
        self.assertNotIn(self.entry_desc(reader)["fields"]["framework"]["values"][0],
                         skip_set)

    def test_rusts_skip_set_is_every_other_owners_reserved_frameworks(self):
        self.assert_skip_set("rust")

    def test_arduinos_skip_set_is_every_other_owners_reserved_frameworks(self):
        self.assert_skip_set("arduino")

    def test_mavens_skip_set_is_every_other_owners_reserved_frameworks(self):
        self.assert_skip_set("maven")

    def test_edas_skip_set_is_every_other_owners_reserved_frameworks(self):
        self.assert_skip_set("eda")

    def test_rust_arduino_and_maven_each_skip_eda_pytest(self):
        for reader in PER_KEY_READERS:
            with self.subTest(reader=reader):
                self.assertIn("eda-pytest", client(reader)._OTHER_STACKS_FRAMEWORKS)
        self.assertEqual(self.schema.get("reserved_frameworks", {}).get("eda"),
                         EDA_FRAMEWORKS)

    def test_rust_arduino_and_maven_each_skip_eda_gate(self):
        self.assertEqual(self.schema.get("reserved_frameworks", {}).get("eda"),
                         EDA_FRAMEWORKS)
        for reader in PER_KEY_READERS:
            with self.subTest(reader=reader):
                self.assertIn("eda-gate", client(reader)._OTHER_STACKS_FRAMEWORKS)
        self.assertNotIn("eda-gate", client("eda")._OTHER_STACKS_FRAMEWORKS)

    def test_rust_arduino_and_maven_each_skip_eda_perfboard(self):
        self.assertEqual(self.schema.get("reserved_frameworks", {}).get("eda"),
                         EDA_FRAMEWORKS)
        for reader in PER_KEY_READERS:
            with self.subTest(reader=reader):
                self.assertIn("eda-perfboard", client(reader)._OTHER_STACKS_FRAMEWORKS)
        self.assertNotIn("eda-perfboard", client("eda")._OTHER_STACKS_FRAMEWORKS)


class AFrameworklessEntryIsRustsTest(_AgreementCase):

    def test_rust_reads_a_frameworkless_entry_and_arduino_and_maven_refuse_it(self):
        project = new_project(self)
        self.assertEqual(self.schema["writer"]["always_writes"], ["framework"])
        for entry in complete_entries(self.schema, "rust", "nextest"):
            frameworkless = {k: v for k, v in entry.items() if k != "framework"}
            with self.subTest(entry=frameworkless):
                self.assertEqual(entry_verdict("rust", project, frameworkless), ACCEPTED)
                for reader in ("arduino", "maven"):
                    self.assertEqual(schema_verdict(self.schema, reader, frameworkless),
                                     REFUSED)
                    self.assertEqual(entry_verdict(reader, project, frameworkless), REFUSED)


class BunRefusesANonBunFrameworkTest(_AgreementCase):

    def test_every_other_stacks_framework_is_refused_in_crucible_targets(self):
        bun = client("bun")
        project = new_project(self)
        base = complete_entries(self.schema, "bun", "vitest")[0]
        self.assertEqual(self.entry_desc("bun")["other_stacks"], REFUSED)
        for framework in sorted(other_frameworks(self.schema, "bun")):
            entry = {**base, "framework": framework}
            with self.subTest(framework=framework):
                write_package(project, {"scripts": {"test:e2e": "vitest run"},
                                        "crucible": {"targets": {"test:e2e": entry}}})
                target, refusal = bun._declared_target(project, "test:e2e")
                self.assertIsNone(target)
                self.assertIn(framework, refusal)
                self.assertIn("framework", refusal)


class BunsKeyRulesHoldTest(_AgreementCase):

    def setUp(self):
        super().setUp()
        self.bun = client("bun")
        self.key = self.entry_desc("bun")["key"]
        self.project = new_project(self)

    def package(self, scripts, targets):
        write_package(self.project, {"scripts": scripts, "crucible": {"targets": targets}})

    def test_an_entry_under_any_script_name_is_read(self):
        entry = complete_entries(self.schema, "bun", "bun-test")[0]
        self.package({"build:docs": "bun test docs"}, {"build:docs": entry})
        target, refusal = self.bun._declared_target(self.project, "build:docs")
        self.assertIsNone(refusal)
        self.assertEqual(target["framework"], "bun-test")

    def test_the_gate_refuses_a_non_bun_test_entry_off_the_test_tier_template(self):
        gate = self.key["gate"]
        head = gate["template"].split("<tier>")[0]
        surface = SimpleNamespace(target=gate["template"])
        args = SimpleNamespace(project_dir=self.project, package_dir=None)
        for framework in self.entry_desc("bun")["fields"]["framework"]["values"]:
            entry = complete_entries(self.schema, "bun", framework)[0]
            exempt = framework in gate["exempt"]
            cases = {  # key, scripts -> off the template?
                ("build", True): not exempt,
                (f"{head}e2e", True): False,
                (f"{head}e2e", False): not exempt,
            }
            for (key, in_scripts), off in cases.items():
                with self.subTest(framework=framework, key=key, in_scripts=in_scripts):
                    scripts = {key: "run it"} if in_scripts else {"other": "run"}
                    self.package(scripts, {key: entry})
                    found = self.bun._off_template_target(args, surface)
                    self.assertEqual(found, key if off else None)
                # The entry marked `"test": true` is exempt (`gate.marked`):
                # never off the template, whatever its framework or key.
                with self.subTest(framework=framework, key=key, in_scripts=in_scripts,
                                  marked=True):
                    marker = self.key["marker"]
                    self.package(scripts, {key: {**entry, marker["field"]: marker["values"][0]}})
                    found = self.bun._off_template_target(args, surface)
                    self.assertIsNone(found, f"the marked entry {key!r} is exempt")
        with self.subTest("the schema states the marked entry exempt"):
            self.assertEqual(gate.get("marked"), "exempt", f"gate={gate!r}")

    def test_one_entry_marked_true_names_its_script(self):
        marker = self.key["marker"]
        entry = {**complete_entries(self.schema, "bun", "vitest")[0],
                 marker["field"]: marker["values"][0]}
        self.package({"test:e2e": "vitest run"}, {"test:e2e": entry})
        self.assertEqual(self.bun._marked_test_script(self.project),
                         ("test:e2e", "vitest", None))

    def test_a_marker_that_is_not_json_true_is_refused(self):
        marker = self.key["marker"]
        base = complete_entries(self.schema, "bun", "vitest")[0]
        for wrong in ("true", 1, False):
            with self.subTest(marker=wrong):
                self.assertNotIn(wrong, [v for v in marker["values"] if v is wrong])
                self.package({"test:e2e": "vitest run"},
                             {"test:e2e": {**base, marker["field"]: wrong}})
                script, framework, refusal = self.bun._marked_test_script(self.project)
                self.assertEqual((script, framework), (None, None))
                self.assertIn("must be true", refusal)

    def test_more_marked_entries_than_allowed_are_refused(self):
        marker = self.key["marker"]
        base = complete_entries(self.schema, "bun", "vitest")[0]
        names = [f"test:t{i}" for i in range(marker["at_most"] + 1)]
        self.package(dict.fromkeys(names, "vitest run"),
                     {n: {**base, marker["field"]: True} for n in names})
        script, _framework, refusal = self.bun._marked_test_script(self.project)
        self.assertIsNone(script)
        for name in names:
            self.assertIn(name, refusal)

    def test_a_marked_script_must_be_present_with_a_body(self):
        marker = self.key["marker"]
        self.assertEqual(marker["script"], "present-with-body")
        entry = {**complete_entries(self.schema, "bun", "vitest")[0], marker["field"]: True}
        for scripts, said in (({"other": "run"}, "does not hold"), ({"test:e2e": "  "}, "empty")):
            with self.subTest(scripts=scripts):
                self.package(scripts, {"test:e2e": entry})
                script, _framework, refusal = self.bun._marked_test_script(self.project)
                self.assertIsNone(script)
                self.assertIn(said, refusal)

    def test_the_marker_scan_passes_over_an_entry_that_is_not_a_table(self):
        marker = self.key["marker"]
        self.assertEqual(marker["entry_not_a_table"], SKIPPED)
        entry = {**complete_entries(self.schema, "bun", "vitest")[0], marker["field"]: True}
        self.package({"test:e2e": "vitest run", "lint": "x"},
                     {"lint": "not-a-table", "test:e2e": entry})
        self.assertEqual(self.bun._marked_test_script(self.project),
                         ("test:e2e", "vitest", None))


class TheBoardListedCodecsAreCheckedAgainstHealthTest(_AgreementCase):

    def board_listed_fields(self):
        """`(path, kind)` for each board-listed field bun states."""
        def walk(prefix, fields):
            for name, desc in fields.items():
                if "fields" in desc:
                    yield from walk(f"{prefix}{name}.", desc["fields"])
                elif isinstance(desc["values"], dict) and "board-listed" in desc["values"]:
                    yield f"{prefix}{name}", desc["values"]["board-listed"]
        return list(walk("", self.entry_desc("bun")["fields"]))

    def test_a_health_listing_the_sample_codec_passes_and_one_omitting_it_refuses(self):
        bun = client("bun")
        # The refusal names the board it read the health from: bind a project
        # this test owns, declaring one. The client is loaded once for the
        # whole process, so the binding it had is restored afterwards.
        project = new_project(self)
        declare_and_require_board(project, _UNREACHABLE_CRUCIBLE_URL,
                                  "bun-crucible.py")
        axi = bun._axi()
        self.addCleanup(axi.bind_project_dir, axi._PROJECT_DIR)
        axi.bind_project_dir(project)
        listed = self.board_listed_fields()
        self.assertEqual(sorted(listed), [("console", "codecs.view"),
                                          ("stream.codec", "codecs.stream")])
        candidates = candidate_entries(self.schema, "bun")
        for path, where in listed:
            kind = where.split(".", 1)[1]
            top, _, sub = path.partition(".")
            entry = next(c for c in candidates
                         if schema_verdict(self.schema, "bun", c) == ACCEPTED
                         and "coverage" not in c and UNLISTED_FIELD not in c
                         and (c.get(top, {}).get(sub) if sub else c.get(top)) == SAMPLE_CODEC)
            target, refusal = bun._read_target_entry("crucible.targets.k", entry)
            self.assertIsNone(refusal)
            with self.subTest(field=path, health="lists"):
                health = {"ok": True, "codecs": {kind: [SAMPLE_CODEC]}}
                self.assertIsNone(bun._target_board_refusal("test:e2e", target, health))
            with self.subTest(field=path, health="omits"):
                health = {"ok": True, "codecs": {kind: ["another-codec"]}}
                refusal = bun._target_board_refusal("test:e2e", target, health)
                self.assertIn(SAMPLE_CODEC, refusal)
                self.assertIn(where, refusal)


class BunsPackageLevelRefusedKeysTest(_AgreementCase):

    def test_each_refused_package_key_is_refused_naming_it(self):
        bun = client("bun")
        project = new_project(self)
        refused = self.schema["stacks"]["bun"]["package"]["refused"]
        self.assertEqual(len(refused), 3)
        for dotted in refused:
            key = dotted.split(".", 1)[1]
            with self.subTest(key=dotted):
                write_package(project, {"crucible": {key: "x"}})
                with self.assertRaises(declaration_refused("bun")) as caught:
                    bun._refuse_old_keys(project, "test")
                self.assertIn(dotted, str(caught.exception))

    def test_a_package_key_the_schema_does_not_refuse_is_not_refused(self):
        bun = client("bun")
        project = new_project(self)
        write_package(project, {"crucible": {"targets": {}, UNLISTED_FIELD: "kept"}})
        self.assertIsNone(bun._refuse_old_keys(project, "test"))


class TheShapeAndParseRulesHoldTest(_AgreementCase):

    def test_a_targets_that_is_not_a_table_is_undeclared(self):
        project = new_project(self)
        for reader in TARGETS_READERS:
            with self.subTest(stack=reader):
                rule = self.entry_desc(reader)["shape"]["targets_not_a_table"]
                write_toml(project, 'targets = "not-a-table"\n')
                expected = ACCEPTED if reader == "rust" else rule
                self.assertEqual(rule, UNDECLARED)
                self.assertEqual(reader_verdict(reader, project, READER_KEYS[reader]), expected)
        with self.subTest(stack="bun"):
            self.assertEqual(self.entry_desc("bun")["shape"]["targets_not_a_table"], UNDECLARED)
            write_package(project, {"scripts": {"test:e2e": "x"},
                                    "crucible": {"targets": "not-a-table"}})
            self.assertEqual(client("bun")._declared_target(project, "test:e2e"), (None, None))

    def test_an_entry_that_is_not_a_table_is_refused(self):
        project = new_project(self)
        for reader in PER_KEY_READERS:
            with self.subTest(stack=reader):
                self.assertEqual(self.entry_desc(reader)["shape"]["entry_not_a_table"], REFUSED)
                write_targets_toml(project, READER_KEYS[reader], "not-a-table")
                self.assertEqual(reader_verdict(reader, project, READER_KEYS[reader]), REFUSED)
        with self.subTest(stack="bun"):
            self.assertEqual(self.entry_desc("bun")["shape"]["entry_not_a_table"], REFUSED)
            write_package(project, {"scripts": {"test:e2e": "x"},
                                    "crucible": {"targets": {"test:e2e": "not-a-table"}}})
            target, refusal = client("bun")._declared_target(project, "test:e2e")
            self.assertIsNone(target)
            self.assertIn("crucible.targets.test:e2e", refusal)

    def test_a_crucible_toml_that_does_not_parse_is_refused_by_the_targets_readers(self):
        project = new_project(self)
        write_toml(project, UNPARSEABLE_TOML)
        for reader in TARGETS_READERS:
            with self.subTest(stack=reader):
                self.assertEqual(self.entry_desc(reader)["shape"]["file_does_not_parse"], REFUSED)
                self.assertEqual(reader_verdict(reader, project, READER_KEYS[reader]), REFUSED)

    def test_a_crucible_toml_that_does_not_parse_declares_no_stack_table(self):
        project = new_project(self)
        write_toml(project, UNPARSEABLE_TOML)
        bun, python = client("bun"), client("python")
        for stack in ("bun", "python"):
            self.assertEqual(
                self.schema["stacks"][stack]["stack_table"]["shape"]["file_does_not_parse"],
                UNDECLARED)
        self.assertIsNone(bun._declared_package_dir(project)[0])
        self.assertEqual(bun._resolve_package_dir(None, project), project)
        self.assertIsNone(python._declared_runner(project)[0])
        default = self.schema["stacks"]["python"]["stack_table"]["fields"]["runner"]["default"]
        self.assertEqual(python._resolve_runner(no_python_args(), project, probe=False), default)


class EachTargetsReadersKeyFormHoldsTest(_AgreementCase):

    def test_arduino_joins_the_native_dir_to_the_make_target(self):
        arduino = client("arduino")
        key = self.entry_desc("arduino")["key"]
        self.assertEqual(arduino._declared_key(SimpleNamespace(dir=None), "unit"),
                         f"{key['dir_default']}/unit")
        self.assertEqual(arduino._declared_key(SimpleNamespace(dir="tests/sim/"), "unit"),
                         "tests/sim/unit")

    def test_an_entry_is_read_under_its_own_key_only(self):
        project = new_project(self)
        others = {"rust": "e2e", "arduino": "tests/native/other", "maven": "unit"}
        for reader in PER_KEY_READERS:
            refused = {**complete_entries(self.schema, reader)[0],
                       self.entry_desc(reader)["refused"][0]: "flag"}
            with self.subTest(stack=reader):
                write_targets_toml(project, READER_KEYS[reader], refused)
                self.assertEqual(reader_verdict(reader, project, READER_KEYS[reader]), REFUSED)
                self.assertEqual(reader_verdict(reader, project, others[reader]),
                                 SKIP_OUTCOME[reader])

    def test_mavens_console_check_refuses_a_wrong_console_for_its_tier(self):
        mvn = client("maven")
        project = new_project(self)
        entry = {**complete_entries(self.schema, "maven")[0], "console": "not-a-declared-value"}
        write_targets_toml(project, "e2e", entry)
        args = SimpleNamespace(project_dir=project, agent=None)
        with self.assertRaises(declaration_refused("maven")) as caught:
            mvn._check_console_declaration(args, "e2e")
        self.assertIn("[targets.e2e]", str(caught.exception))
        self.assertIn("console", str(caught.exception))


class TheStackTablesHoldTest(_AgreementCase):

    def test_bun_package_dir_must_be_a_directory_holding_the_named_file(self):
        bun = client("bun")
        project = new_project(self)
        holds = (self.schema["stacks"]["bun"]["stack_table"]["fields"]["package_dir"]
                 ["values"]["path"]["holds"])
        Path(project, "pkg").mkdir()
        Path(project, "pkg", holds).write_text("{}", encoding="utf-8")
        Path(project, "empty").mkdir()
        write_toml(project, '[bun]\npackage_dir = "pkg"\n')
        self.assertEqual(bun._resolve_package_dir(None, project), os.path.join(project, "pkg"))
        for value in ('"empty"', '""', "5"):
            with self.subTest(package_dir=value):
                write_toml(project, f"[bun]\npackage_dir = {value}\n")
                with self.assertRaises(bun.PackageDirRefused):
                    bun._resolve_package_dir(None, project)
        write_toml(project, "[bun]\n")
        self.assertEqual(bun._resolve_package_dir(None, project), project)

    def test_python_runner_accepts_each_value_refuses_another_and_defaults(self):
        python = client("python")
        project = new_project(self)
        runner = self.schema["stacks"]["python"]["stack_table"]["fields"]["runner"]
        for value in runner["values"]:
            with self.subTest(runner=value):
                write_toml(project, f'[python]\nrunner = "{value}"\n')
                self.assertEqual(python._resolve_runner(no_python_args(), project,
                                                        probe=False), value)
        write_toml(project, '[python]\nrunner = "not-a-declared-value"\n')
        with self.assertRaises(python.RunnerRefused) as caught:
            python._resolve_runner(no_python_args(), project, probe=False)
        self.assertIn("not-a-declared-value", str(caught.exception))
        write_toml(project, "[python]\n")
        self.assertEqual(python._resolve_runner(no_python_args(), project, probe=False),
                         runner["default"])

    def test_the_runner_flag_overrides_the_declared_runner(self):
        python = client("python")
        project = new_project(self)
        runner = self.schema["stacks"]["python"]["stack_table"]["fields"]["runner"]
        self.assertEqual(runner["overridden_by"], python._RUNNER_FLAG)
        for declared in ('"unittest"', '"not-a-declared-value"'):
            with self.subTest(declared=declared):
                write_toml(project, f"[python]\nrunner = {declared}\n")
                args = no_python_args(runner="pytest")
                self.assertEqual(python._resolve_runner(args, project, probe=False), "pytest")


def path_field_entries(project, desc):
    """`[go] module_dir`-style values generated from a `{"path": {"holds":
    <file>}}` field descriptor, laid down under `project`, each with what the
    descriptor says of it: a directory holding the named file is the declared
    dir; a directory without it, one that does not exist, an empty string and
    a value that is not a string declare no usable dir. Returns
    `[(toml value, the dir it names or None)]`."""
    holds = desc["values"]["path"]["holds"]
    Path(project, "declared").mkdir()
    Path(project, "declared", holds).write_text("module example.com/declared\n",
                                                encoding="utf-8")
    Path(project, "nested", "deeper").mkdir(parents=True)
    Path(project, "nested", "deeper", holds).write_text(
        "module example.com/deeper\n", encoding="utf-8")
    Path(project, "lacking").mkdir()
    return [('"declared"', os.path.join(project, "declared")),
            ('"nested/deeper"', os.path.join(project, "nested", "deeper")),
            ('"lacking"', None), ('"absent"', None), ('""', None), ("5", None)]


class TheGoModuleDirAgreesWithTheSchemaTest(_AgreementCase):
    """The go client's module-dir check (`_module_dir`, the run's module
    resolved from the project dir, no flag, no environment, a working
    directory holding no go.mod), driven with `[go] module_dir` values
    generated from the schema's `go` stack table."""

    def setUp(self):
        super().setUp()
        self.go = client("go")
        self.table = self.schema["stacks"]["go"]["stack_table"]
        self.desc = self.table["fields"]["module_dir"]
        self.project = new_project(self)

    def resolve(self):
        return self.go._module_dir(None, self.project, self.project)

    def test_each_generated_module_dir_gets_the_schemas_verdict(self):
        self.assertEqual((self.table["file"], self.table["table"]), ("crucible.toml", "go"))
        for value, names in path_field_entries(self.project, self.desc):
            with self.subTest(module_dir=value):
                write_toml(self.project, f"[go]\nmodule_dir = {value}\n")
                module, why = self.resolve()
                self.assertEqual(module, names, f"module_dir = {value}: {why!r}")
                if names is None:
                    self.assertIsInstance(why, str)
                    self.assertTrue(why, "a module dir that cannot be used says why")
                else:
                    self.assertIsNone(why)

    def test_a_named_dir_without_the_held_file_is_refused_naming_it(self):
        path_field_entries(self.project, self.desc)
        write_toml(self.project, '[go]\nmodule_dir = "lacking"\n')
        module, why = self.resolve()
        self.assertIsNone(module)
        self.assertIn("lacking", why)
        self.assertIn(self.desc["values"]["path"]["holds"], why)

    def test_no_module_dir_declares_the_schemas_default(self):
        self.assertIsNone(self.desc["default"])
        self.assertIs(self.desc["required"], False)
        write_toml(self.project, "[go]\n")
        self.assertEqual(self.resolve()[0], self.desc["default"])
        Path(self.project, "crucible.toml").unlink()
        self.assertEqual(self.resolve()[0], self.desc["default"])

    def test_a_crucible_toml_that_does_not_parse_declares_no_module_dir(self):
        self.assertEqual(self.table["shape"]["file_does_not_parse"], UNDECLARED)
        path_field_entries(self.project, self.desc)
        write_toml(self.project, '[go\nmodule_dir = "declared"\n')
        self.assertIsNone(self.go._declared_module_dir(self.project))
        module, why = self.resolve()
        self.assertIsNone(module, "an unparseable crucible.toml declares nothing")
        self.assertIn("no go module was found", why)

    def test_the_module_the_working_directory_is_in_comes_before_the_table(self):
        path_field_entries(self.project, self.desc)
        write_toml(self.project, '[go]\nmodule_dir = "declared"\n')
        inside = os.path.join(self.project, "nested", "deeper")
        self.assertEqual(self.go._module_dir(None, self.project, inside)[0], inside)

    def test_go_reads_no_targets_entry_and_go_test_is_its_reserved_framework(self):
        self.assertIsNone(self.schema["stacks"]["go"]["entry"])
        self.assertEqual(self.schema["reserved_frameworks"]["go"], ["go-test"])
        self.assertEqual(self.go.GO_TEST_CODEC, "go-test")


class TheEdaEntryAgreesWithTheSchemaTest(_AgreementCase):
    """eda's `[targets."<tier>[/<label>]"]` entry, driven through the key's
    tiers and label and the `paths` list form, against the path fixture."""

    def setUp(self):
        super().setUp()
        self.eda = client("eda")
        self.project = new_project(self)

    def eda_entry(self):
        """eda's first complete valid entry, generated from its descriptor."""
        self.entry_desc("eda")
        entries = complete_entries(self.schema, "eda", "eda-pytest")
        self.assertTrue(entries, "no complete eda entry is generated from the schema")
        return entries[0]

    def paths_desc(self):
        return self.entry_desc("eda")["fields"]["paths"]

    def read_entry(self, key, entry):
        """The one entry eda declares from `entry` under `key`."""
        write_path_fixture(self.project)
        write_targets_toml(self.project, key, entry)
        declared = self.eda._read_declaration(self.project).entries
        self.assertEqual(len(declared), 1, f"eda declares {declared!r}")
        return declared[0]

    def refusal(self, key, entry):
        """The words of the refusal eda raises for `entry` under `key`."""
        write_path_fixture(self.project)
        write_targets_toml(self.project, key, entry)
        with self.assertRaises(declaration_refused("eda")) as caught:
            self.eda._read_declaration(self.project)
        return str(caught.exception)

    def test_the_keys_tiers_are_the_tiers_an_eda_entry_may_name(self):
        key = self.entry_desc("eda")["key"]
        self.assertEqual(key["form"], "tier[/label]")
        self.assertEqual(key["tiers"], ["unit", "module", "integration", "e2e", "bdd"])
        self.assertEqual(key["label"], "non-empty")
        self.assertEqual(sorted(self.eda._entry_tiers()), sorted(key["tiers"]))

    def test_every_tier_is_accepted_bare_and_with_a_label(self):
        key_desc = self.entry_desc("eda")["key"]
        entry = self.eda_entry()
        keys = sample_keys(key_desc)
        self.assertEqual(len(keys), 2 * len(key_desc["tiers"]))
        for key in keys:
            tier, _slash, label = key.partition("/")
            with self.subTest(key=key):
                self.assertEqual(schema_verdict(self.schema, "eda", entry, key), ACCEPTED)
                declared = self.read_entry(key, entry)
                self.assertEqual((declared.key, declared.tier, declared.label),
                                 (key, tier, label or None))
                self.assertEqual(declared.paths, tuple(entry["paths"]))

    def test_a_tier_it_does_not_list_and_an_empty_label_are_refused_naming_the_key(self):
        key_desc = self.entry_desc("eda")["key"]
        entry = self.eda_entry()
        keys = wrong_keys(key_desc)
        self.assertIn(f"{key_desc['tiers'][0]}/", keys)
        for key in keys:
            with self.subTest(key=key):
                self.assertEqual(schema_verdict(self.schema, "eda", entry, key), REFUSED)
                self.assertEqual(entry_verdict("eda", self.project, entry, key), REFUSED)
                self.assertIn(f'[targets."{key}"]', self.refusal(key, entry))

    def test_every_valid_paths_shape_is_accepted_a_file_a_directory_and_a_node_id(self):
        samples = sample_values(self.paths_desc())
        items = {item for sample in samples for item in sample}
        self.assertEqual(items, {FIXTURE_FILE, FIXTURE_DIR, f"{FIXTURE_FILE}::{FIXTURE_NODE}"})
        for value in samples:
            entry = {**self.eda_entry(), "paths": value}
            with self.subTest(paths=value):
                self.assertEqual(schema_verdict(self.schema, "eda", entry), ACCEPTED)
                self.assertEqual(self.read_entry(READER_KEYS["eda"], entry).paths,
                                 tuple(value))

    def test_a_missing_empty_or_non_list_paths_is_refused_naming_paths(self):
        base = self.eda_entry()
        wrong = wrong_values(self.paths_desc())
        self.assertIn([], wrong)
        self.assertTrue(any(not isinstance(w, list) for w in wrong))
        cases = [{k: v for k, v in base.items() if k != "paths"}]
        cases += [{**base, "paths": w} for w in wrong]
        for entry in cases:
            with self.subTest(entry=_short(entry)):
                self.assertEqual(schema_verdict(self.schema, "eda", entry), REFUSED)
                self.assertIn("`paths`", self.refusal(READER_KEYS["eda"], entry))

    def test_absolute_paths_inside_the_project_are_generated_and_judged_like_relative_ones(self):
        desc = self.paths_desc()
        relative = (FIXTURE_FILE, FIXTURE_DIR, f"{FIXTURE_FILE}::{FIXTURE_NODE}")
        absolute = [os.path.join(self.project, p) for p in relative]
        samples = sample_values(desc, self.project)
        for item in absolute:
            self.assertIn([item], samples)
        missing = os.path.join(self.project, MISSING_PATH)
        self.assertIn([missing], wrong_values(desc, self.project))
        carried = {item for c in candidate_entries(self.schema, "eda", self.project)
                   if isinstance(c, dict) and isinstance(c.get("paths"), list)
                   for item in c["paths"] if isinstance(item, str)}
        self.assertLessEqual({*absolute, missing}, carried,
                             "the generated entries carry the absolute paths")
        for item in absolute:
            entry = {**self.eda_entry(), "paths": [item]}
            with self.subTest(accepted=item):
                self.assertTrue(value_ok(desc, [item]))
                self.assertEqual(schema_verdict(self.schema, "eda", entry), ACCEPTED)
                self.assertEqual(self.read_entry(READER_KEYS["eda"], entry).paths, (item,))
        with self.subTest(refused=missing):
            self.assertFalse(value_ok(desc, [missing]))
            message = self.refusal(READER_KEYS["eda"], {**self.eda_entry(), "paths": [missing]})
            self.assertIn(repr(missing), message)
            self.assertIn("does not exist", message)

    def test_a_path_that_does_not_exist_is_refused_naming_it(self):
        base = self.eda_entry()
        wrong = wrong_values(self.paths_desc())
        for item in (MISSING_PATH, f"{MISSING_PATH}::{FIXTURE_NODE}"):
            entry = {**base, "paths": [item]}
            with self.subTest(item=item):
                self.assertIn([item], wrong)
                self.assertFalse(value_ok(self.paths_desc(), [item]))
                message = self.refusal(READER_KEYS["eda"], entry)
                self.assertIn(repr(item), message)
                self.assertIn("does not exist", message)

    def test_a_frameworkless_entry_is_skipped_and_nothing_in_it_refused(self):
        self.assertEqual(self.entry_desc("eda")["frameworkless"], SKIPPED)
        base = self.eda_entry()
        for paths in (base["paths"], [MISSING_PATH], [], "not-a-list"):
            frameworkless = {"paths": paths}
            with self.subTest(paths=paths):
                self.assertEqual(schema_verdict(self.schema, "eda", frameworkless), SKIPPED)
                write_path_fixture(self.project)
                write_targets_entries(self.project, {"unit": frameworkless, "e2e": base})
                self.assertEqual(reader_verdict("eda", self.project, "unit"), UNDECLARED)
                self.assertEqual(reader_verdict("eda", self.project, "e2e"), ACCEPTED)

    def test_an_entry_that_is_not_a_table_is_skipped(self):
        shape = self.entry_desc("eda")["shape"]
        self.assertEqual(shape, {"targets_not_a_table": UNDECLARED,
                                 "entry_not_a_table": SKIPPED,
                                 "file_does_not_parse": REFUSED})
        self.assertEqual(schema_verdict(self.schema, "eda", "not-a-table"), SKIPPED)
        write_path_fixture(self.project)
        write_targets_entries(self.project, {"unit": "not-a-table", "e2e": self.eda_entry()})
        self.assertEqual(reader_verdict("eda", self.project, "unit"), UNDECLARED)
        self.assertEqual(reader_verdict("eda", self.project, "e2e"), ACCEPTED)


class TheEdaGateEntryAgreesWithTheSchemaTest(_AgreementCase):
    """eda's `eda-gate` entry: a `script` naming an existing `.py` file and the
    `crucible-events` stream, driven through the framework's `when` rules and
    the `.py` file path form, against the path fixture."""

    KEY = "integration/net"

    def setUp(self):
        super().setUp()
        self.eda = client("eda")
        self.project = new_project(self)

    def rule(self, framework):
        """The `when` rule eda's `framework` field states for `framework`."""
        when = self.entry_desc("eda")["fields"]["framework"].get("when") or {}
        self.assertIn(framework, when, f"the framework field states no rule for {framework}")
        return when[framework]

    def script_desc(self):
        fields = self.entry_desc("eda")["fields"]
        self.assertIn("script", fields, "the eda entry lists no `script` field")
        return fields["script"]

    def stream_desc(self):
        fields = self.entry_desc("eda")["fields"]
        self.assertIn("stream", fields, "the eda entry lists no `stream` field")
        return fields["stream"]

    def declare(self, entry, key=None):
        """eda's declaration of `entry` under `key`, beside the path fixture;
        a refusal propagates."""
        write_path_fixture(self.project)
        write_targets_toml(self.project, key or self.KEY, entry)
        return self.eda._read_declaration(self.project)

    def read(self, entry, key=None):
        """eda's declaration of `entry`, which it must accept: a refusal
        fails the test, naming it."""
        try:
            return self.declare(entry, key)
        except declaration_refused("eda") as refusal:
            raise self.failureException(
                f"eda refuses the entry {entry!r}: {refusal}") from refusal

    def assert_refused_naming(self, entry, field):
        """The schema refuses `entry`, and eda refuses it naming the table,
        `field` and the file -- never the framework."""
        self.assertEqual(schema_verdict(self.schema, "eda", entry), REFUSED)
        with self.assertRaises(declaration_refused("eda")) as caught:
            self.declare(entry)
        message = str(caught.exception)
        self.assertIn(f'[targets."{self.KEY}"] `{field}`', message)
        self.assertIn(os.path.join(self.project, "crucible.toml"), message)
        self.assertNotIn("`framework`", message)
        return message

    def test_the_complete_gate_entry_is_generated_and_read_under_its_key(self):
        self.assertEqual(complete_entries(self.schema, "eda", "eda-gate"), [GATE_ENTRY])
        self.assertEqual(schema_verdict(self.schema, "eda", GATE_ENTRY), ACCEPTED)
        declared = self.read(GATE_ENTRY).entries
        self.assertEqual(len(declared), 1, f"eda declares {declared!r}")
        self.assertEqual((declared[0].key, declared[0].tier, declared[0].label),
                         (self.KEY, "integration", "net"))

    def test_a_script_named_by_its_absolute_path_is_read(self):
        absolute = os.path.join(self.project, FIXTURE_FILE)
        entry = {**GATE_ENTRY, "script": absolute}
        declared = self.read(entry).entries
        self.assertEqual([(e.key, e.tier, e.label) for e in declared],
                         [(self.KEY, "integration", "net")])

    def test_the_script_names_an_existing_py_file(self):
        self.assertEqual(self.script_desc()["values"],
                         {"path": {"is": "file", "suffix": ".py"}})
        self.assertEqual(sample_values(self.script_desc()), [FIXTURE_FILE])
        self.assertTrue(value_ok(self.script_desc(), FIXTURE_FILE))

    def test_a_missing_script_is_refused_naming_script(self):
        self.assertEqual(self.rule("eda-gate").get("requires"),
                         {"script": True, "stream": True})
        entry = {k: v for k, v in GATE_ENTRY.items() if k != "script"}
        self.assert_refused_naming(entry, "script")

    def test_a_script_that_is_missing_a_directory_or_not_py_is_refused_naming_script(self):
        wrong = wrong_values(self.script_desc())
        for value in (MISSING_PATH, FIXTURE_DIR, FIXTURE_EXECUTABLE):
            self.assertIn(value, wrong)
        for value in wrong:
            with self.subTest(script=value):
                self.assertFalse(value_ok(self.script_desc(), value))
                self.assert_refused_naming({**GATE_ENTRY, "script": value}, "script")

    def test_a_missing_stream_is_refused_naming_stream(self):
        entry = {k: v for k, v in GATE_ENTRY.items() if k != "stream"}
        self.assert_refused_naming(entry, "stream")

    def test_a_stream_with_another_codec_or_path_is_refused_naming_stream(self):
        self.assertEqual(complete_value(self.stream_desc()), GATE_STREAM)
        for stream in ({**GATE_STREAM, "codec": "nextest"},
                       {**GATE_STREAM, "codec": SAMPLE_CODEC},
                       {**GATE_STREAM, "path": "env:OTHER_STREAM"},
                       {**GATE_STREAM, "path": "stdout"},
                       {"codec": "crucible-events"},
                       "not-a-table"):
            with self.subTest(stream=stream):
                self.assert_refused_naming({**GATE_ENTRY, "stream": stream}, "stream")

    def test_paths_junit_console_or_coverage_beside_eda_gate_is_refused_naming_it(self):
        forbidden = when_forbidden(self.rule("eda-gate"))
        self.assertEqual(sorted(forbidden), ["console", "coverage", "document",
                                             "height_limit_mm", "junit", "netlist",
                                             "paths", "results"])
        values = {"paths": [FIXTURE_DIR], "junit": "flag", "console": SAMPLE_CODEC,
                  "coverage": "lcov"}
        for field in values:
            with self.subTest(field=field):
                self.assert_refused_naming({**GATE_ENTRY, field: values[field]}, field)

    def test_script_or_stream_beside_eda_pytest_is_refused_naming_it(self):
        pytest_entry = complete_entries(self.schema, "eda", "eda-pytest")[0]
        self.assertEqual(self.rule("eda-pytest").get("requires"), {"paths": True})
        self.assertEqual(sorted(when_forbidden(self.rule("eda-pytest"))),
                         ["document", "height_limit_mm", "netlist", "results",
                          "script", "stream"])
        for field, value in (("script", FIXTURE_FILE), ("stream", GATE_STREAM)):
            with self.subTest(field=field):
                self.assert_refused_naming({**pytest_entry, field: value}, field)

    def test_an_eda_pytest_entry_still_needs_its_paths(self):
        self.assertIs(self.entry_desc("eda")["fields"]["paths"]["required"], False)
        self.assert_refused_naming({"framework": "eda-pytest"}, "paths")


class ThePytestAndGateEntriesRefuseTheBoardFieldsTest(_AgreementCase):
    """A board's fields (`document`, `results`, `height_limit_mm`, `netlist`) belong to
    `[[eda.perfboard.boards]]`: beside an `eda-pytest` or `eda-gate` entry
    each is still refused, naming the entry's table and the field."""

    KEY = "module/layout"

    def setUp(self):
        super().setUp()
        self.eda = client("eda")
        self.project = new_project(self)

    def rule(self, framework):
        """The `when` rule eda's `framework` field states for `framework`."""
        when = self.entry_desc("eda")["fields"]["framework"].get("when") or {}
        self.assertIn(framework, when, f"the framework field states no rule for {framework}")
        return when[framework]

    def assert_refused_naming(self, entry, field):
        """The schema refuses `entry`, and eda refuses it naming the table,
        `field` and the file -- never the framework."""
        self.assertEqual(schema_verdict(self.schema, "eda", entry), REFUSED)
        write_path_fixture(self.project)
        write_targets_toml(self.project, self.KEY, entry)
        with self.assertRaises(declaration_refused("eda")) as caught:
            self.eda._read_declaration(self.project)
        message = str(caught.exception)
        self.assertIn(f'[targets."{self.KEY}"] `{field}`', message)
        self.assertIn(os.path.join(self.project, "crucible.toml"), message)
        self.assertNotIn("`framework`", message)
        return message

    def test_document_results_or_height_limit_beside_eda_pytest_is_refused_naming_it(self):
        pytest_entry = complete_entries(self.schema, "eda", "eda-pytest")[0]
        for field, value in PERFBOARD_FIELDS.items():
            with self.subTest(field=field):
                self.assertIn(field, when_forbidden(self.rule("eda-pytest")))
                self.assert_refused_naming({**pytest_entry, field: value}, field)

    def test_document_results_or_height_limit_beside_eda_gate_is_refused_naming_it(self):
        for field, value in PERFBOARD_FIELDS.items():
            with self.subTest(field=field):
                self.assertIn(field, when_forbidden(self.rule("eda-gate")))
                self.assert_refused_naming({**GATE_ENTRY, field: value}, field)

    def test_the_entry_lists_no_board_field_and_no_rule_for_the_retired_framework(self):
        fields = self.entry_desc("eda")["fields"]
        for field in PERFBOARD_FIELDS:
            with self.subTest(field=field):
                self.assertNotIn(field, fields,
                                 f"`{field}` is a board's, not a [targets] entry's")
        self.assertEqual(fields["framework"]["values"], EDA_TARGET_FRAMEWORKS)
        self.assertNotIn(RETIRED_PERFBOARD, fields["framework"].get("when") or {})

class TheEdaPythonTableAgreesWithTheSchemaTest(_AgreementCase):
    """`[eda] python`: a path relative to the project dir naming an executable
    file, overridden by `--python`, then `$EDA_CRUCIBLE_PYTHON`."""

    def setUp(self):
        super().setUp()
        self.eda = client("eda")
        self.project = new_project(self)

    def table(self):
        self.entry_desc("eda")
        return self.schema["stacks"]["eda"]["stack_table"]

    def declaration(self, text):
        write_path_fixture(self.project)
        write_toml(self.project, text)
        return self.eda._read_declaration(self.project)

    def refusal(self, text):
        with self.assertRaises(declaration_refused("eda")) as caught:
            self.declaration(text)
        return str(caught.exception)

    def test_each_generated_python_gets_the_schemas_verdict(self):
        python = self.table()["fields"]["python"]
        self.assertEqual(sample_values(python), [FIXTURE_EXECUTABLE])
        for value in sample_values(python):
            with self.subTest(accepted=value):
                self.assertTrue(value_ok(python, value))
                declared = self.declaration(f"[eda]\npython = {toml_value(value)}\n")
                self.assertEqual(declared.python, os.path.join(self.project, str(value)))
        wrong = wrong_values(python)
        self.assertIn(FIXTURE_FILE, wrong)
        for value in wrong:
            with self.subTest(refused=value):
                self.assertFalse(value_ok(python, value))
                message = self.refusal(f"[eda]\npython = {toml_value(value)}\n")
                self.assertIn("[eda] `python`", message)

    def test_an_absolute_python_inside_the_project_is_judged_by_the_fixture_it_names(self):
        python = self.table()["fields"]["python"]
        executable = os.path.join(self.project, FIXTURE_EXECUTABLE)
        samples = sample_values(python, self.project)
        self.assertEqual(samples, [FIXTURE_EXECUTABLE, executable])
        for value in samples:
            with self.subTest(accepted=value):
                self.assertTrue(value_ok(python, value))
                declared = self.declaration(f"[eda]\npython = {toml_value(value)}\n")
                self.assertEqual(declared.python, os.path.join(self.project, value))
        wrong = wrong_values(python, self.project)
        absolute = [os.path.join(self.project, p) for p in (FIXTURE_FILE, MISSING_PATH)]
        for value in absolute:
            self.assertIn(value, wrong)
        for value in wrong:
            with self.subTest(refused=value):
                self.assertFalse(value_ok(python, value))
                message = self.refusal(f"[eda]\npython = {toml_value(value)}\n")
                self.assertIn("[eda] `python`", message)

    def test_an_eda_that_is_not_a_table_is_refused(self):
        self.assertEqual(self.table()["shape"]["table_not_a_table"], REFUSED)
        message = self.refusal('eda = "not-a-table"\n')
        self.assertIn("[eda]", message)
        self.assertIn("is not a table", message)

    def test_a_crucible_toml_that_does_not_parse_is_refused(self):
        self.assertEqual(self.table()["shape"]["file_does_not_parse"], REFUSED)
        self.assertIn("does not parse", self.refusal(UNPARSEABLE_TOML))

    def test_no_python_declares_the_schemas_default(self):
        default = self.table()["fields"]["python"]["default"]
        self.assertIsNone(default)
        for text in ("", "[eda]\n"):
            with self.subTest(text=text):
                self.assertEqual(self.declaration(text).python, default)

    def test_the_python_flag_then_the_variable_override_the_declared_python(self):
        python = self.table()["fields"]["python"]
        self.assertEqual(python["overridden_by"], "--python, then $EDA_CRUCIBLE_PYTHON")
        declaration = self.declaration(f'[eda]\npython = "{FIXTURE_EXECUTABLE}"\n')
        declared = os.path.join(self.project, FIXTURE_EXECUTABLE)
        flag = os.path.join(self.project, "flag", "python")
        variable = os.path.join(self.project, "variable", "python")
        resolve = self.eda._resolve_python
        self.assertEqual(resolve(SimpleNamespace(python=None), declaration), declared)
        os.environ["EDA_CRUCIBLE_PYTHON"] = variable
        self.assertEqual(resolve(SimpleNamespace(python=None), declaration), variable)
        self.assertEqual(resolve(SimpleNamespace(python=flag), declaration), flag)


class _EdaTablesCase(_AgreementCase):
    """eda's own table and its sub-tables, generated from the schema's eda
    stack table and judged by eda's own reader in a temporary project
    holding the path fixture."""

    def setUp(self):
        super().setUp()
        self.eda = client("eda")
        self.project = new_project(self)

    # ── the schema ─────────────────────────────────────────────────────────
    def table(self):
        self.entry_desc("eda")
        return self.schema["stacks"]["eda"]["stack_table"]

    def sub_table(self, name):
        tables = sub_tables(self.table())
        self.assertIn(name, tables, f"the schema's eda table states no `{name}` table")
        return tables[name]

    def capabilities(self):
        """The capability map the schema's eda table states under `traits`."""
        name, capabilities = capability_map(self.table())
        self.assertEqual(name, "traits",
                         "the schema's eda table states no capability map under `traits`")
        self.assertTrue(capabilities, "the schema's capability map lists no capability")
        return capabilities

    def named(self):
        """`{tool table: (capability, tool)}`: every table a trait names."""
        named = named_tables(self.table())
        self.assertTrue(named, "the schema's eda table states no table a trait names")
        return named

    def completing(self, capability, tool):
        """The tool tables the trait `capability = tool` names, each
        complete."""
        return {name: complete_table(self.sub_table(name))
                for name, pair in named_tables(self.table()).items()
                if pair == (capability, tool)}

    def toml(self, traits=None, tables=None, own=None):
        """crucible.toml text: `own` in `[eda]`, `traits` (when not None) in
        `[eda.traits]`, then each of `tables`."""
        declared = {} if traits is None else {"traits": traits}
        declared.update(tables or {})
        return stack_table_toml(self.table(), own, declared)

    # ── the reader ─────────────────────────────────────────────────────────
    def toml_path(self):
        return os.path.join(self.project, "crucible.toml")

    def declaration(self, text):
        """eda's declaration of `text` beside the path fixture; a refusal
        propagates."""
        write_path_fixture(self.project)
        write_toml(self.project, text)
        return self.eda._read_declaration(self.project)

    def accepted(self, text):
        """eda's declaration of `text`, which it must accept: a refusal fails
        the test, naming it."""
        try:
            return self.declaration(text)
        except declaration_refused("eda") as refusal:
            raise self.failureException(
                f"eda refuses {text!r}: {refusal}") from refusal

    def refusal(self, text):
        """eda's refusal of `text`: `(its detail, its detail and help)`,
        each with its backticks dropped, so `[eda] `erc`` reads `[eda]
        erc`."""
        with self.assertRaises(declaration_refused("eda"),
                               msg=f"eda accepts {text!r}") as caught:
            self.declaration(text)
        refusal = caught.exception
        detail = str(refusal).replace("`", "")
        words = " ".join([str(refusal), *map(str, getattr(refusal, "help", []))])
        return detail, words.replace("`", "")

    def assert_names_the_file(self, detail, text):
        self.assertIn(self.toml_path(), detail,
                      f"the refusal of {text!r} names the file; {detail!r}")

    def board_entries(self, capability, tool):
        """`[(key, framework)]` of the entries the complete tables the trait
        `capability = tool` names declare: one entry per element of an array
        of tables (`module/layout/<document stem>` of framework
        `eda-perfboard` per board, `integration/sim/<deck stem>` of framework
        `eda-ngspice` per deck), none for any other table."""
        entries = []
        for name, body in self.completing(capability, tool).items():
            desc = self.sub_table(name)
            if desc.get("array"):
                self.assertIn(name, ARRAY_ENTRIES, f"no entry form for the array `{name}`")
                field, prefix, framework = ARRAY_ENTRIES[name]
                for element in body[desc["array"]]:
                    entries.append((prefix + Path(element[field]).stem, framework))
        return entries


class TheEdaCapabilityMapAgreesWithTheSchemaTest(_EdaTablesCase):
    """`[eda.traits]`: each capability the schema's map lists, at each of its
    tools, is read beside the tool table it names; no traits at all, or an
    empty `[eda.traits]`, declares none; an unlisted capability, and a
    capability at a value it does not list, is refused naming `[eda.traits]`,
    the key, the file and the map's vocabulary."""

    def test_each_generated_trait_is_read_and_each_wrong_one_refused_naming_the_vocabulary(self):
        capabilities = self.capabilities()
        for text in ("", "[eda]\n", self.toml(traits={})):
            with self.subTest(no_trait=text):
                declared = self.accepted(text)
                self.assertEqual(declared.entries, ())
        for pair in map_samples(capabilities):
            ((capability, tool),) = pair.items()
            text = self.toml(traits=pair, tables=self.completing(capability, tool))
            with self.subTest(accepted=pair):
                declared = self.accepted(text)
                self.assertEqual([(e.key, e.framework) for e in declared.entries],
                                 self.board_entries(capability, tool),
                                 f"the entries {pair!r}'s tables declare")
                self.assertIsNone(declared.python)
        vocabulary = vocabulary_words(capabilities)
        wrong = map_wrong(capabilities)
        self.assertIn({"netlist": WRONG_VALUE}, wrong)
        for pair in wrong:
            ((capability, _value),) = pair.items()
            text = self.toml(traits=pair)
            with self.subTest(refused=pair):
                detail, words = self.refusal(text)
                self.assertIn("[eda.traits]", detail)
                self.assertIn(capability, detail)
                self.assert_names_the_file(detail, text)
                self.assertIn(vocabulary, words,
                              f"the refusal of {pair!r} names the vocabulary")

    def test_traits_that_is_not_a_table_is_refused_naming_eda_traits(self):
        self.capabilities()
        text = '[eda]\ntraits = "skidl"\n'
        detail, _words = self.refusal(text)
        self.assertIn("[eda.traits]", detail)
        self.assert_names_the_file(detail, text)


class TheEdaSkidlTableAgreesWithTheSchemaTest(_EdaTablesCase):
    """`[eda.skidl] scripts`: a non-empty list of SKiDL scripts, each naming
    an existing `.py` file relative to the project dir or absolute, declared
    beside the trait that names `[eda.skidl]`. Its values are generated from
    the schema's `skidl` table and judged by eda's own reader."""

    #: A second script the project holds beside the path fixture, named by
    #: its absolute path.
    SECOND_SCRIPT = os.path.join("boards", "controller", "board.py")

    def scripts(self):
        """The `scripts` field the schema's `skidl` table states."""
        fields = self.sub_table("skidl").get("fields") or {}
        self.assertIn("scripts", fields, "the schema's skidl table states no `scripts` field")
        return fields["scripts"]

    def trait(self):
        """The trait that names `[eda.skidl]`, as `{capability: tool}`."""
        self.assertIn("skidl", self.named(), "no trait names the skidl table")
        capability, tool = self.named()["skidl"]
        return {capability: tool}

    def skidl(self, scripts):
        return self.toml(traits=self.trait(), tables={"skidl": {"scripts": scripts}})

    def assert_scripts_refused(self, value):
        """eda refuses `[eda.skidl] scripts = <value>`, naming the table, the
        field and the file -- never the `[eda] python` field."""
        text = self.skidl(value)
        detail, _words = self.refusal(text)
        self.assertIn("[eda.skidl] scripts", detail)
        self.assert_names_the_file(detail, text)
        self.assertNotIn("[eda] python", detail)

    def test_each_generated_scripts_is_read_and_each_wrong_one_refused_naming_the_field(self):
        scripts = self.scripts()
        samples = sample_values(scripts)
        self.assertEqual(samples, [[FIXTURE_FILE]])
        for value in samples:
            with self.subTest(accepted=value):
                self.assertTrue(value_ok(scripts, value))
                declared = self.accepted(self.skidl(value))
                self.assertEqual(declared.entries, ())
                self.assertIsNone(declared.python)
        wrong = wrong_values(scripts)
        # A non-list, an empty list, a non-string item, a missing path, a
        # directory and a file that is not `.py` are each generated.
        for value in (WRONG_VALUE, [], [NOT_A_PATH], [MISSING_PATH], [FIXTURE_DIR],
                      [FIXTURE_EXECUTABLE]):
            self.assertIn(value, wrong)
        for value in wrong:
            with self.subTest(refused=value):
                self.assertFalse(value_ok(scripts, value))
                self.assert_scripts_refused(value)

    def test_an_absolute_script_is_read_and_one_missing_or_not_py_is_refused(self):
        self.scripts()
        write_path_fixture(self.project)
        absolute = os.path.join(self.project, self.SECOND_SCRIPT)
        Path(absolute).parent.mkdir(parents=True)
        Path(absolute).write_text("print('erc')\n", encoding="utf-8")
        declared = self.accepted(self.skidl([FIXTURE_FILE, absolute]))
        self.assertEqual(declared.entries, ())
        for rel in (MISSING_PATH, FIXTURE_EXECUTABLE, FIXTURE_DIR):
            with self.subTest(absolute=rel):
                self.assert_scripts_refused([os.path.join(self.project, rel)])

    def test_a_valid_skidl_leaves_python_checked_as_before(self):
        self.scripts()
        tables = {"skidl": {"scripts": [FIXTURE_FILE]}}
        declared = self.accepted(self.toml(traits=self.trait(), tables=tables,
                                           own={"python": FIXTURE_EXECUTABLE}))
        self.assertEqual(declared.python, os.path.join(self.project, FIXTURE_EXECUTABLE))
        detail, _words = self.refusal(self.toml(traits=self.trait(), tables=tables,
                                                own={"python": FIXTURE_FILE}))
        self.assertIn("[eda] python", detail)
        self.assertNotIn("scripts", detail)

    def test_a_valid_skidl_leaves_the_eda_entries_read_as_before(self):
        self.scripts()
        declared = self.accepted(
            f'[targets."unit"]\nframework = "eda-pytest"\npaths = ["{FIXTURE_DIR}"]\n\n'
            + self.skidl([FIXTURE_FILE]))
        self.assertEqual([(e.key, e.tier, e.paths) for e in declared.entries],
                         [("unit", "unit", (FIXTURE_DIR,))])


class TheEdaKicadTableAgreesWithTheSchemaTest(_EdaTablesCase):
    """`[eda.kicad]`: `pcb`, a list of existing `.kicad_pcb` files, and
    `sch`, a list of existing `.kicad_sch` files, each relative to the
    project dir or absolute, declared beside the trait that names
    `[eda.kicad]`. Each field's values are generated from the schema's
    `kicad` table, against the path fixture's `.kicad_pcb` and `.kicad_sch`
    candidates, and judged by eda's own reader, each field declared alone."""

    #: Each field and the fixture candidate its samples are drawn from.
    CANDIDATES = {"pcb": FIXTURE_KICAD_PCB, "sch": FIXTURE_KICAD_SCH}

    def field(self, name):
        """The field `name` the schema's `kicad` table states."""
        fields = self.sub_table("kicad").get("fields") or {}
        self.assertIn(name, fields, f"the schema's kicad table states no `{name}` field")
        return fields[name]

    def trait(self):
        """The trait that names `[eda.kicad]`, as `{capability: tool}`."""
        self.assertIn("kicad", self.named(), "no trait names the kicad table")
        capability, tool = self.named()["kicad"]
        return {capability: tool}

    def kicad(self, **fields):
        return self.toml(traits=self.trait(), tables={"kicad": fields})

    def assert_field_refused(self, name, value):
        """eda refuses `[eda.kicad] <name> = <value>`, naming the table, the
        field and the file."""
        text = self.kicad(**{name: value})
        detail, _words = self.refusal(text)
        self.assertIn(f"[eda.kicad] {name}", detail)
        self.assert_names_the_file(detail, text)

    def test_the_trait_that_names_the_kicad_table_is_drc_kicad(self):
        self.assertEqual(self.trait(), {"drc": "kicad"})

    def test_each_generated_value_is_read_and_each_wrong_one_refused_naming_the_field(self):
        for name, candidate in self.CANDIDATES.items():
            desc = self.field(name)
            samples = sample_values(desc)
            self.assertIn([candidate], samples, f"`{name}` is sampled with {candidate!r}")
            for value in samples:
                with self.subTest(field=name, accepted=value):
                    self.assertTrue(value_ok(desc, value))
                    declared = self.accepted(self.kicad(**{name: value}))
                    self.assertEqual(declared.entries, ())
                    self.assertIsNone(declared.python)
            wrong = wrong_values(desc)
            # A non-list, a non-string item, a missing path, a directory, a
            # `.py` file and the other KiCad suffix are each generated.
            other = FIXTURE_KICAD_SCH if name == "pcb" else FIXTURE_KICAD_PCB
            for value in (WRONG_VALUE, [NOT_A_PATH], [MISSING_PATH], [FIXTURE_DIR],
                          [FIXTURE_FILE], [other]):
                self.assertIn(value, wrong, f"`{name}`'s wrong values hold {value!r}")
            for value in wrong:
                if value == []:
                    continue  # a lone empty list is the agreement's refusal
                with self.subTest(field=name, refused=value):
                    self.assertFalse(value_ok(desc, value))
                    self.assert_field_refused(name, value)

    def test_both_fields_together_are_read(self):
        declared = self.accepted(self.kicad(pcb=[FIXTURE_KICAD_PCB], sch=[FIXTURE_KICAD_SCH]))
        self.assertEqual(declared.entries, ())

    def test_an_absolute_kicad_file_is_read_and_one_missing_is_refused(self):
        write_path_fixture(self.project)
        for name, candidate in self.CANDIDATES.items():
            with self.subTest(field=name):
                declared = self.accepted(self.kicad(**{name: [os.path.join(self.project,
                                                                            candidate)]}))
                self.assertEqual(declared.entries, ())
                self.assert_field_refused(name, [os.path.join(self.project, MISSING_PATH)])


class TheEdaToolTablesEnvAgreesWithTheSchemaTest(_EdaTablesCase):
    """`[eda.skidl] env` and `[eda.kicad] env`: a table of names to string
    values, each name matching the schema's name pattern and none of its
    protected names or patterns, declared beside the table's complete
    fields. Each table's values are generated from the schema's `env` field
    (its mapping form) and judged by eda's own reader."""

    #: The spec's protected names and patterns, in its order.
    PROTECTED = ("PATH", "HOME", "DOCKER_HOST", "XDG_*", "LD_*", "PYTHON*",
                 "CRUCIBLE_*", "HERMETIC_*", "EDA_CRUCIBLE_*", "QT_QPA_PLATFORM",
                 "DISPLAY", "WAYLAND_DISPLAY", "SANDESH_PROJECT", "SANDESH_ADDRESS",
                 "WORKFLOW_ORCHESTRATOR", "PROJECT_TOKEN", "PROJECT_STACKS",
                 "KNOWLEDGE_CATEGORY")

    def env(self, name):
        """The `env` field the schema's `name` table states."""
        fields = self.sub_table(name).get("fields") or {}
        self.assertIn("env", fields, f"the schema's {name} table states no `env` field")
        return fields["env"]

    def declared_with(self, name, env):
        """The table `name`, complete, with `env`, beside the trait naming it."""
        capability, tool = self.named()[name]
        body = {k: v for k, v in complete_table(self.sub_table(name)).items() if k != "env"}
        return self.toml(traits={capability: tool}, tables={name: {**body, "env": env}})

    def test_each_generated_env_is_read_and_each_wrong_one_refused_naming_it(self):
        for name in ("skidl", "kicad"):
            desc = self.env(name)
            samples = sample_values(desc)
            for value in ({SAMPLE_ENV_NAME: SAMPLE_ENV_VALUE}, {SAMPLE_ENV_NAME: ""},
                          LITERAL_ENV_VALUES, {}):
                self.assertIn(value, samples, f"`{name} env` is sampled with {value!r}")
            for value in samples:
                with self.subTest(table=name, accepted=value):
                    self.assertTrue(value_ok(desc, value))
                    declared = self.accepted(self.declared_with(name, value))
                    self.assertEqual(declared.entries, ())
                    self.assertIsNone(declared.python)
            wrong = wrong_values(desc)
            expected = ([WRONG_VALUE, [SAMPLE_ENV_NAME], 7]
                        + [{n: SAMPLE_ENV_VALUE} for n in WRONG_ENV_NAMES]
                        + [{SAMPLE_ENV_NAME: v} for v in WRONG_ENV_VALUES]
                        + [{protected_sample(p): SAMPLE_ENV_VALUE} for p in self.PROTECTED])
            for value in expected:
                self.assertIn(value, wrong, f"`{name} env`'s wrong values hold {value!r}")
            for value in wrong:
                with self.subTest(table=name, refused=value):
                    self.assertFalse(value_ok(desc, value))
                    text = self.declared_with(name, value)
                    detail, _words = self.refusal(text)
                    self.assertIn(f"[eda.{name}] env", detail)
                    self.assert_names_the_file(detail, text)
                    self.assertNotRegex(detail, r"is not a key .* accepts",
                                        "env is a key the table accepts")

    def near_misses(self, protected):
        """Valid names just beside each `protected` entry, none of them
        protected: every non-empty proper prefix of a prefix entry's prefix
        (`P` … `PYTHO` beside `PYTHON*`, `L` and `LD` beside `LD_*`), and an
        exact entry less its last letter and with one letter more (`PAT` and
        `PATHX` beside `PATH`)."""
        names = []
        for entry in protected:
            if entry.endswith("*"):
                prefix = entry[:-1]
                names += [prefix[:end] for end in range(1, len(prefix))]
            else:
                names += [entry[:-1], entry + "X"]
        return [name for name in dict.fromkeys(names)
                if not any(protected_name(p, name) for p in protected)]

    def test_each_table_protects_exactly_the_spec_s_names(self):
        for name in ("skidl", "kicad"):
            with self.subTest(table=name):
                form = self.env(name)["values"]["mapping"]
                self.assertEqual(tuple(form.get("protected") or ()), self.PROTECTED)

    def test_a_name_beside_each_protected_entry_is_read(self):
        """eda protects no name the schema leaves open: every near miss of
        every protected entry, declared together, is read as declared."""
        for name in ("skidl", "kicad"):
            form = self.env(name)["values"]["mapping"]
            near = self.near_misses(form.get("protected") or ())
            for expected in ("PYTHO", "LD", "XD", "XDG", "CRUCIBL", "CRUCIBLE",
                             "HERMETI", "EDA_CRUCIBL", "PAT", "PATHX", "DISPLAYX"):
                self.assertIn(expected, near, f"`{name} env`'s near misses hold {expected!r}")
            env = dict.fromkeys(near, SAMPLE_ENV_VALUE)
            with self.subTest(table=name):
                self.assertTrue(value_ok(self.env(name), env))
                declared = self.accepted(self.declared_with(name, env))
                self.assertEqual(dict(getattr(declared, f"{name}_env")), env)

    def test_env_alone_does_not_satisfy_the_kicad_tables_one_of(self):
        desc = self.sub_table("kicad")
        self.env("kicad")
        self.assertNotIn("env", one_of_fields(desc))
        capability, tool = self.named()["kicad"]
        text = self.toml(traits={capability: tool},
                         tables={"kicad": {"env": {SAMPLE_ENV_NAME: SAMPLE_ENV_VALUE}}})
        detail, words = self.refusal(text)
        self.assertNotIn("[eda.kicad] env", detail)
        said = words.replace(self.toml_path(), "")
        for field in one_of_fields(desc):
            self.assertRegex(said, rf"\b{re.escape(field)}\b")


class TheEdaAgreementHoldsTest(_EdaTablesCase):
    """The agreement the schema states with `named_by`: a trait whose tool
    table is missing or empty is refused naming the key to declare; a tool
    table no trait names is refused naming `[eda.traits]` and the trait to
    add."""

    def test_a_trait_whose_tool_table_is_missing_or_empty_is_refused_naming_the_key(self):
        self.assertIn("perfboard", self.named(), "no trait names the perfboard table")
        self.assertIn("kicad", self.named(), "no trait names the kicad table")
        for name, (capability, tool) in self.named().items():
            desc = self.sub_table(name)
            # A table that requires no field on its own is refused naming
            # the table and the fields its `requires.one_of` lists (every
            # field it lists when it states no `one_of`).
            names = ([] if required_fields(desc)
                     else one_of_fields(desc) or list(desc.get("fields") or {}))
            self.assertTrue(required_fields(desc) or names,
                            f"the `{name}` table states no field")
            key = declare_words(self.table(), name, desc)
            empties = [{}, {name: {}}]
            if desc.get("array"):
                empties.append({name: {desc["array"]: []}})
            for tables in empties:
                text = self.toml(traits={capability: tool}, tables=tables)
                with self.subTest(trait=(capability, tool), tables=tables):
                    detail, words = self.refusal(text)
                    self.assert_names_the_file(detail, text)
                    self.assertIn(key, words, f"the refusal names {key!r}")
                    said = words.replace(key, "").replace(self.toml_path(), "")
                    for field in names:
                        self.assertRegex(said, rf"\b{re.escape(field)}\b",
                                         f"the refusal names the field {field!r}")

    def test_a_tool_table_no_trait_names_is_refused_naming_the_trait_to_add(self):
        for name, (capability, tool) in self.named().items():
            complete = {name: complete_table(self.sub_table(name))}
            for traits in (None, {}):
                text = self.toml(traits=traits, tables=complete)
                with self.subTest(table=name, traits=traits):
                    detail, words = self.refusal(text)
                    self.assert_names_the_file(detail, text)
                    self.assertIn(f"{self.table()['table']}.{name}", detail)
                    self.assertIn("[eda.traits]", words)
                    self.assertIn(trait_words(capability, tool), words)

    def one_of_tables(self):
        """`{name: (its one_of fields, its trait)}` for every table a trait
        names whose `requires` states `one_of`."""
        tables = {name: (one_of_fields(self.sub_table(name)), pair)
                  for name, pair in self.named().items()
                  if one_of_fields(self.sub_table(name))}
        self.assertIn("kicad", tables, "the kicad table states no `requires: {one_of}`")
        return tables

    def test_a_table_declaring_none_of_its_one_of_lists_is_refused_naming_each(self):
        for name, (one_of, (capability, tool)) in self.one_of_tables().items():
            table = table_words(self.table(), name)
            nones = [{}, *({field: []} for field in one_of), {field: [] for field in one_of}]
            for body in nones:
                text = self.toml(traits={capability: tool}, tables={name: body})
                with self.subTest(table=name, declared=body):
                    detail, words = self.refusal(text)
                    self.assert_names_the_file(detail, text)
                    self.assertIn(table, words, f"the refusal names {table!r}")
                    said = words.replace(table, "").replace(self.toml_path(), "")
                    for field in one_of:
                        self.assertRegex(said, rf"\b{re.escape(field)}\b",
                                         f"the refusal names the field {field!r}")

    def test_a_table_declaring_any_one_of_its_one_of_lists_non_empty_is_read(self):
        for name, (one_of, (capability, tool)) in self.one_of_tables().items():
            fields = self.sub_table(name).get("fields") or {}
            for field in one_of:
                self.assertIn(field, fields, f"`{name}` lists no field {field!r}")
                value = next((v for v in sample_values(fields[field]) if v), None)
                self.assertIsNotNone(value, f"`{field}` has no non-empty sample")
                others = {other: [] for other in one_of if other != field}
                for body in ({field: value}, {field: value, **others}):
                    with self.subTest(table=name, declared=body):
                        declared = self.accepted(
                            self.toml(traits={capability: tool}, tables={name: body}))
                        self.assertEqual(declared.entries, ())


class TheEdaRetiredFieldsAgreeWithTheSchemaTest(_EdaTablesCase):
    """Each field the schema's eda table states as `retired` is refused at
    any value, beside a complete declaration or alone, naming the field, the
    file, its new home and the trait to add."""

    def test_each_retired_field_is_refused_naming_its_new_home_and_the_trait_to_add(self):
        retired = retired_fields(self.table())
        self.assertIn("erc", retired, "the schema's eda table states no retired `erc`")
        for field, home in retired.items():
            (trait,) = home["trait"].items()
            new_home = f"{table_words(self.table(), home['table'])} {home['field']}"
            complete = self.completing(*trait)
            self.assertIn(home["table"], complete,
                          f"the trait {trait!r} does not name {home['table']!r}")
            for value in ([FIXTURE_FILE], []):
                for traits, tables in ((None, None), (dict([trait]), complete)):
                    text = self.toml(traits=traits, tables=tables, own={field: value})
                    with self.subTest(field=field, value=value, beside=tables):
                        detail, words = self.refusal(text)
                        self.assertIn(f"[eda] {field}", detail)
                        self.assert_names_the_file(detail, text)
                        self.assertIn(new_home, words)
                        self.assertIn(trait_words(*trait), words)


class TheEdaClosedTablesAgreeWithTheSchemaTest(_EdaTablesCase):
    """`[eda]` and each of its sub-tables the schema states `closed` refuses
    a key it does not list, naming the table, the key, the file and every key
    it accepts."""

    def assert_refused_naming_the_accepted_keys(self, text, table, desc):
        detail, words = self.refusal(text)
        self.assertIn(table, detail)
        self.assertIn(UNLISTED_KEY, detail)
        self.assert_names_the_file(detail, text)
        for key in accepted_keys(desc):
            self.assertIn(key, words, f"the refusal names the accepted key {key!r}")

    def test_the_eda_table_refuses_an_unlisted_key_naming_the_keys_it_accepts(self):
        table = self.table()
        self.assertIs(table.get("closed"), True, "the schema's eda table is not closed")
        self.assertEqual(set(accepted_keys(table)) >= {"python", "traits", "skidl",
                                                       "perfboard", "kicad"}, True,
                         f"the eda table accepts {accepted_keys(table)!r}")
        self.assert_refused_naming_the_accepted_keys(
            self.toml(own={UNLISTED_KEY: "kept"}), "[eda]", table)

    def test_each_closed_sub_table_refuses_an_unlisted_key_naming_the_keys_it_accepts(self):
        named = self.named()
        closed = {name: desc for name, desc in sub_tables(self.table()).items()
                  if desc.get("closed") is True}
        self.assertEqual(set(closed) >= {"traits", "skidl"}, True,
                         f"the closed sub-tables are {sorted(closed)!r}")
        self.assertIn("perfboard", closed, f"the closed sub-tables are {sorted(closed)!r}")
        for name, desc in closed.items():
            where = table_words(self.table(), name)
            if "map" in desc:
                text = self.toml(traits={UNLISTED_KEY: "kept"})
            elif desc.get("array"):
                # A closed array of tables closes each element: the board.
                capability, tool = named[name]
                body = {desc["array"]: [{**complete_element(desc), UNLISTED_KEY: "kept"}]}
                tables = {**self.completing(capability, tool), name: body}
                text = self.toml(traits={capability: tool}, tables=tables)
                where = array_words(self.table(), name, desc)
            else:
                capability, tool = named[name]
                body = {**complete_table(desc), UNLISTED_KEY: "kept"}
                tables = {**self.completing(capability, tool), name: body}
                text = self.toml(traits={capability: tool}, tables=tables)
            with self.subTest(table=name):
                self.assert_refused_naming_the_accepted_keys(text, where, desc)


class TheEdaPerfboardBoardsAgreeWithTheSchemaTest(_EdaTablesCase):
    """`[[eda.perfboard.boards]]`: the array of tables `layout = "perfboard"`
    names, each board a `document` naming an existing `.perf` file, a
    `results` directory that may not exist yet, an optional positive
    `height_limit_mm` and an optional `netlist` naming an existing `.net`
    file. Each board is read as one `module/layout/<document stem>` entry of
    framework `eda-perfboard`, its netlist resolved against the project dir
    (None when it declares none); a fault in a board is refused naming
    `[[eda.perfboard.boards]]`, the field and the file. Its values are
    generated from the schema's `perfboard` table."""

    def boards_desc(self):
        desc = self.sub_table("perfboard")
        self.assertEqual(desc.get("array"), "boards",
                         f"the perfboard table is no array of boards; {desc!r}")
        return desc

    def field_desc(self, name):
        fields = self.boards_desc().get("fields") or {}
        self.assertIn(name, fields, f"a board lists no `{name}` field")
        return fields[name]

    def trait(self):
        """The trait that names the perfboard table, as `{capability: tool}`."""
        self.assertIn("perfboard", self.named(), "no trait names the perfboard table")
        capability, tool = self.named()["perfboard"]
        return {capability: tool}

    def boards(self, *boards):
        return self.toml(traits=self.trait(), tables={"perfboard": {"boards": list(boards)}})

    def assert_read_as_a_board(self, board, key=BOARD_KEY):
        """eda reads `board` as the one `eda-perfboard` entry under `key`,
        its document and results resolved against the project dir, its
        height limit as declared, and creates no results directory."""
        self.boards_desc()
        declared = self.accepted(self.boards(board)).entries
        self.assertEqual([(e.key, e.tier, e.framework) for e in declared],
                         [(key, "module", RETIRED_PERFBOARD)])
        layout = declared[0].layout
        self.assertEqual(
            (layout.document, layout.results, layout.height_limit_mm),
            (os.path.join(self.project, board["document"]),
             os.path.join(self.project, board["results"]), board.get("height_limit_mm")))
        if "netlist" in board:
            self.assertEqual(layout.netlist, os.path.join(self.project, board["netlist"]),
                             "the board's netlist is read resolved against the project dir")
        self.assertFalse(os.path.exists(os.path.join(self.project, FIXTURE_RESULTS)),
                         "reading the declaration creates no results directory")

    def assert_board_refused_naming(self, board, field):
        """eda refuses `board`, naming `[[eda.perfboard.boards]]`, `field`
        and the file -- never a framework."""
        text = self.boards(board)
        with self.assertRaises(declaration_refused("eda"), msg=f"eda accepts {text!r}") as caught:
            self.declaration(text)
        message = str(caught.exception)
        self.assertIn(BOARDS, message)
        self.assertIn(f"`{field}`", message)
        self.assertIn(self.toml_path(), message)
        self.assertNotIn("`framework`", message)
        return message

    def test_the_board_fields_are_a_perf_document_a_results_directory_and_a_height_limit(self):
        desc = self.boards_desc()
        self.assertEqual(desc.get("named_by"), {"layout": "perfboard"})
        self.assertIs(desc.get("closed"), True)
        self.assertEqual(set(desc.get("fields") or {}), set(PERFBOARD_FIELDS))
        self.assertEqual(required_fields(desc), ["document", "results"])

    def test_every_generated_board_is_read_as_one_module_layout_entry(self):
        document, results, height = (self.field_desc(name)
                                     for name in ("document", "results", "height_limit_mm"))
        self.assertEqual(sample_values(document), [FIXTURE_PERF])
        self.assertEqual(sample_values(results), [FIXTURE_RESULTS, FIXTURE_DIR])
        self.assertEqual(sample_values(height), [20, 13.5])
        for value in sample_values(results):
            for limit in sample_values(height):
                board = {"document": FIXTURE_PERF, "results": value, "height_limit_mm": limit}
                with self.subTest(board=board):
                    self.assert_read_as_a_board(board)

    def test_a_board_without_a_height_limit_is_read_with_none(self):
        self.assertIs(self.field_desc("height_limit_mm")["required"], False)
        self.assert_read_as_a_board({"document": FIXTURE_PERF, "results": FIXTURE_RESULTS})

    def test_the_netlist_names_an_existing_net_file_and_is_optional(self):
        netlist = self.field_desc("netlist")
        self.assertEqual(netlist["values"], {"path": {"is": "file", "suffix": ".net"}})
        self.assertIs(netlist["required"], False)
        self.assertIn("default", netlist, "`netlist` states its default")
        self.assertIsNone(netlist["default"])

    def test_every_generated_netlist_is_read_resolved_against_the_project_dir(self):
        samples = sample_values(self.field_desc("netlist"))
        self.assertEqual(samples, [FIXTURE_NET])
        for value in samples:
            with self.subTest(netlist=value):
                self.assertTrue(value_ok(self.field_desc("netlist"), value))
                self.assert_read_as_a_board({**PERFBOARD_FIELDS, "netlist": value})

    def test_a_netlist_named_by_its_absolute_path_is_read(self):
        absolute = os.path.join(self.project, FIXTURE_NET)
        self.assert_read_as_a_board({**PERFBOARD_FIELDS, "netlist": absolute})

    def test_a_board_without_a_netlist_is_read_with_none(self):
        board = {k: v for k, v in PERFBOARD_FIELDS.items() if k != "netlist"}
        self.assert_read_as_a_board(board)
        layout = self.accepted(self.boards(board)).entries[0].layout
        self.assertIsNone(layout.netlist, "a board that declares no netlist reads None")

    def test_a_netlist_that_is_missing_a_directory_not_net_or_not_a_path_is_refused(self):
        netlist = self.field_desc("netlist")
        wrong = wrong_values(netlist)
        for value in (MISSING_PATH, FIXTURE_DIR, FIXTURE_FILE, FIXTURE_PERF, "", NOT_A_PATH):
            self.assertIn(value, wrong)
        missing_net = "layout/absent.net"
        for value in [*wrong, missing_net, os.path.join(self.project, missing_net)]:
            with self.subTest(netlist=value):
                self.assertFalse(value_ok(netlist, value))
                self.assert_board_refused_naming({**PERFBOARD_FIELDS, "netlist": value},
                                                 "netlist")

    def test_a_document_and_results_named_by_absolute_paths_are_read(self):
        document = os.path.join(self.project, FIXTURE_PERF)
        results = os.path.join(self.project, "captures", "layout-results")
        self.assert_read_as_a_board({"document": document, "results": results})
        self.assertFalse(os.path.exists(results), "an absolute results dir is never created")

    def test_a_results_naming_an_existing_directory_is_read_inside_and_outside_the_project(self):
        results = self.field_desc("results")
        outside = str(PERFBOARD_DOCUMENT.parent)
        for value in (FIXTURE_DIR, os.path.join(self.project, FIXTURE_DIR), outside):
            with self.subTest(results=value):
                self.assertTrue(value_ok(results, value))
                self.assert_read_as_a_board({**PERFBOARD_FIELDS, "results": value})

    def test_a_board_missing_its_document_or_results_is_refused_naming_it(self):
        for field in ("document", "results"):
            with self.subTest(field=field):
                self.assertIs(self.field_desc(field)["required"], True)
                board = {k: v for k, v in PERFBOARD_FIELDS.items() if k != field}
                self.assert_board_refused_naming(board, field)

    def test_a_document_that_is_missing_a_directory_or_not_perf_is_refused_naming_document(self):
        document = self.field_desc("document")
        self.assertEqual(document["values"], {"path": {"is": "file", "suffix": ".perf"}})
        wrong = wrong_values(document)
        for value in (MISSING_PATH, FIXTURE_DIR, FIXTURE_FILE, FIXTURE_EXECUTABLE, "",
                      NOT_A_PATH):
            self.assertIn(value, wrong)
        missing_perf = "layout/absent.perf"
        for value in [*wrong, missing_perf, os.path.join(self.project, missing_perf)]:
            with self.subTest(document=value):
                self.assertFalse(value_ok(document, value))
                self.assert_board_refused_naming({**PERFBOARD_FIELDS, "document": value},
                                                 "document")

    def test_a_results_that_is_not_a_path_or_names_an_existing_file_is_refused(self):
        results = self.field_desc("results")
        self.assertEqual(results["values"], {"path": {"is": "directory", "exists": "optional"}})
        inside = os.path.join(self.project, FIXTURE_FILE)
        outside = str(PERFBOARD_DOCUMENT)
        self.assertEqual(wrong_values(results, self.project),
                         [FIXTURE_FILE, inside, outside, NOT_A_PATH])
        for value in (FIXTURE_FILE, inside, outside, NOT_A_PATH):
            with self.subTest(results=value):
                self.assertFalse(value_ok(results, value))
                self.assert_board_refused_naming({**PERFBOARD_FIELDS, "results": value},
                                                 "results")

    def test_a_zero_negative_or_non_numeric_height_limit_is_refused_naming_it(self):
        height = self.field_desc("height_limit_mm")
        self.assertEqual(height["values"], {"number": {"above": 0}})
        self.assertEqual(wrong_values(height), list(WRONG_NUMBERS))
        for value in WRONG_NUMBERS:
            with self.subTest(height_limit_mm=value):
                self.assertFalse(value_ok(height, value))
                self.assert_board_refused_naming({**PERFBOARD_FIELDS, "height_limit_mm": value},
                                                 "height_limit_mm")

    def test_boards_leave_the_pytest_and_gate_entries_read_as_before(self):
        self.boards_desc()
        pytest_entry = complete_entries(self.schema, "eda", "eda-pytest")[0]
        targets = (f'[targets."unit"]\nframework = "eda-pytest"\n'
                   f'paths = {toml_value(pytest_entry["paths"])}\n\n'
                   f'[targets."integration/net"]\nframework = "eda-gate"\n'
                   f'script = "{FIXTURE_FILE}"\nstream = {toml_value(GATE_STREAM)}\n\n')
        declared = self.accepted(targets + self.boards(PERFBOARD_FIELDS)).entries
        self.assertEqual(sorted((e.key, e.framework) for e in declared),
                         [("integration/net", "eda-gate"), (BOARD_KEY, RETIRED_PERFBOARD),
                          ("unit", "eda-pytest")])
        by_key = {e.key: e for e in declared}
        self.assertEqual(by_key["unit"].paths, tuple(pytest_entry["paths"]))
        self.assertEqual(by_key["integration/net"].script,
                         os.path.join(self.project, FIXTURE_FILE))


class TheEdaNgspiceDecksAgreeWithTheSchemaTest(_EdaTablesCase):
    """`[[eda.ngspice.decks]]`: the array of tables `sim = "ngspice"` names,
    each deck a `deck` naming an existing `.cir` file and an optional `meas`
    mapping each measurement name to its bounds, beside the table's own
    optional `env`. Each deck is read as one `integration/sim/<deck stem>`
    entry of framework `eda-ngspice`; a fault is refused naming the decks'
    table and the file. Its values are generated from the schema's `ngspice`
    table and judged by eda's own reader."""

    def ngspice_desc(self):
        desc = self.sub_table("ngspice")
        self.assertEqual(desc.get("array"), "decks",
                         f"the ngspice table is no array of decks; {desc!r}")
        return desc

    def field_desc(self, name):
        fields = self.ngspice_desc().get("fields") or {}
        self.assertIn(name, fields, f"a deck lists no `{name}` field")
        return fields[name]

    def env_desc(self):
        own = table_fields(self.ngspice_desc())
        self.assertIn("env", own, "[eda.ngspice] itself lists no `env` field")
        return own["env"]

    def trait(self):
        """The trait that names the ngspice table, as `{capability: tool}`."""
        self.assertIn("ngspice", self.named(), "no trait names the ngspice table")
        capability, tool = self.named()["ngspice"]
        return {capability: tool}

    def decks(self, *decks, **own):
        """crucible.toml text: the trait, `[eda.ngspice]` holding `own`, and
        one `[[eda.ngspice.decks]]` per deck."""
        return self.toml(traits=self.trait(),
                         tables={"ngspice": {**own, "decks": list(decks)}})

    def entries(self, text):
        return [(e.key, e.tier, e.framework) for e in self.accepted(text).entries]

    def assert_refused_naming_the_decks(self, text, *named):
        """eda refuses `text` naming the decks' table, the file and each of
        `named`; answers `(detail, words)`."""
        detail, words = self.refusal(text)
        self.assertIn("eda.ngspice.decks", detail, f"the refusal names the decks; {detail!r}")
        self.assert_names_the_file(detail, text)
        for name in named:
            self.assertIn(name, detail, f"the refusal names {name!r}")
        return detail, words

    def test_the_trait_that_names_the_ngspice_table_is_sim_ngspice(self):
        self.assertEqual(self.trait(), {"sim": "ngspice"})

    def test_the_vocabulary_names_sim_ngspice_after_drc_kicad(self):
        capabilities = self.capabilities()
        self.assertEqual(vocabulary_words(capabilities), VOCABULARY_WITH_SIM)
        text = self.toml(traits={"thermal": "ngspice"})
        _detail, words = self.refusal(text)
        self.assertIn(VOCABULARY_WITH_SIM, words)

    def test_each_generated_deck_is_read_as_one_integration_sim_entry(self):
        desc = self.field_desc("deck")
        samples = sample_values(desc)
        self.assertEqual(samples, [FIXTURE_CIR])
        for value in [*samples, os.path.join(self.project, FIXTURE_CIR)]:
            with self.subTest(accepted=value):
                self.assertTrue(value_ok(desc, value))
                self.assertEqual(self.entries(self.decks({"deck": value})),
                                 [(DECK_KEY, "integration", NGSPICE_FRAMEWORK)])

    def test_each_wrong_deck_is_refused_naming_the_decks_deck_field(self):
        desc = self.field_desc("deck")
        wrong = wrong_values(desc)
        # A missing path, a directory, a `.py` file, a `.perf` document, an
        # empty string and a non-string are each generated.
        for value in (MISSING_PATH, FIXTURE_DIR, FIXTURE_FILE, FIXTURE_PERF, "", NOT_A_PATH):
            self.assertIn(value, wrong, f"`deck`'s wrong values hold {value!r}")
        for value in [*wrong, os.path.join(self.project, MISSING_PATH)]:
            with self.subTest(refused=value):
                self.assertFalse(value_ok(desc, value))
                self.assert_refused_naming_the_decks(self.decks({"deck": value}),
                                                     f"{DECKS} deck")

    def test_a_deck_with_no_deck_field_is_refused_naming_it(self):
        self.assertIs(self.field_desc("deck").get("required"), True)
        detail, _words = self.assert_refused_naming_the_decks(
            self.decks({"meas": {SAMPLE_MEAS_NAMES[0]: {"max": 1}}}))
        # `decks` in the table's name never counts as naming `deck`.
        self.assertRegex(detail.replace(self.toml_path(), ""), r"\bdeck\b")

    def test_each_generated_meas_is_read_beside_its_deck(self):
        desc = self.field_desc("meas")
        self.assertIs(desc.get("required"), False, "`meas` is optional")
        samples = sample_values(desc)
        first = SAMPLE_MEAS_NAMES[0]
        for value in ({}, {first: {"min": -5}}, {first: {"max": 20}},
                      {first: {"min": -5, "max": -5}}, {first: {"min": -5, "max": 20}}):
            self.assertIn(value, samples, f"`meas` is sampled with {value!r}")
        for value in samples:
            with self.subTest(accepted=value):
                self.assertTrue(value_ok(desc, value))
                self.assertEqual(self.entries(self.decks({"deck": FIXTURE_CIR, "meas": value})),
                                 [(DECK_KEY, "integration", NGSPICE_FRAMEWORK)])

    def test_each_wrong_meas_is_refused_naming_the_decks_and_what_it_refuses(self):
        desc = self.field_desc("meas")
        wrong = wrong_values(desc)
        first = SAMPLE_MEAS_NAMES[0]
        bound = {"min": -5}
        for value in ({first: {}}, {first: {"min": True}}, {first: {"max": float("inf")}},
                      {first: {"min": 20, "max": -5}}, {first: {UNLISTED_KEY: -5}},
                      {"runs": bound}, {"RUNS": bound}, {"Runs": bound}, {"v out": bound},
                      {"v=out": bound}, {first: bound, first.capitalize(): bound}):
            self.assertIn(value, wrong, f"`meas`'s wrong values hold {value!r}")
        for value in wrong:
            with self.subTest(refused=value):
                self.assertFalse(value_ok(desc, value))
                text = self.decks({"deck": FIXTURE_CIR, "meas": value})
                detail, _words = self.assert_refused_naming_the_decks(text)
                if isinstance(value, dict) and value:
                    self.assertTrue(any(str(name) in detail or repr(name)[1:-1] in detail
                                        for name in value),
                                    f"the refusal names the measurement; {detail!r}")

    def test_each_generated_env_is_read_and_each_wrong_one_refused_naming_it(self):
        desc = self.env_desc()
        skidl_env = (self.sub_table("skidl").get("fields") or {}).get("env") or {}
        self.assertEqual(desc.get("values"), skidl_env.get("values"),
                         "[eda.ngspice] env takes the form every tool table's env takes")
        for value in sample_values(desc):
            with self.subTest(accepted=value):
                self.assertTrue(value_ok(desc, value))
                declared = self.accepted(self.decks({"deck": FIXTURE_CIR}, env=value))
                self.assertEqual(dict(declared.ngspice_env), value)
        for value in wrong_values(desc):
            with self.subTest(refused=value):
                self.assertFalse(value_ok(desc, value))
                text = self.decks({"deck": FIXTURE_CIR}, env=value)
                detail, _words = self.refusal(text)
                self.assertIn("[eda.ngspice] env", detail)
                self.assert_names_the_file(detail, text)
                self.assertNotRegex(detail, r"is not a key .* accepts",
                                    "env is a key [eda.ngspice] accepts")

    def test_the_ngspice_table_itself_refuses_an_unlisted_key_naming_decks_and_env(self):
        desc = self.ngspice_desc()
        self.assertIs(desc.get("closed"), True)
        self.assertEqual(table_keys(desc), ["decks", "env"])
        text = self.decks({"deck": FIXTURE_CIR}, **{UNLISTED_KEY: "kept"})
        detail, words = self.refusal(text)
        self.assertIn("[eda.ngspice]", detail)
        self.assertIn(UNLISTED_KEY, detail)
        self.assert_names_the_file(detail, text)
        said = words.replace(self.toml_path(), "").replace(f"[eda.ngspice] {UNLISTED_KEY}", "")
        for key in table_keys(desc):
            self.assertRegex(said, rf"\b{key}\b", f"the refusal names the accepted key {key!r}")

    def test_a_deck_refuses_an_unlisted_key_naming_deck_and_meas(self):
        desc = self.ngspice_desc()
        self.assertEqual(accepted_keys(desc), ["deck", "meas"])
        text = self.decks({"deck": FIXTURE_CIR, UNLISTED_KEY: "kept"})
        _detail, words = self.assert_refused_naming_the_decks(text, UNLISTED_KEY)
        said = (words.replace(self.toml_path(), "").replace(DECKS, "")
                .replace(FIXTURE_CIR, ""))
        for key in accepted_keys(desc):
            self.assertRegex(said, rf"\b{key}\b", f"the refusal names the accepted key {key!r}")

    def test_sim_ngspice_with_no_deck_is_refused_naming_the_decks_table(self):
        trait = self.trait()
        for tables in ({}, {"ngspice": {}}, {"ngspice": {"decks": []}}):
            text = self.toml(traits=trait, tables=tables)
            with self.subTest(tables=tables):
                detail, words = self.refusal(text)
                self.assert_names_the_file(detail, text)
                self.assertIn(DECKS, words)

    def test_decks_with_no_sim_trait_are_refused_naming_the_trait_to_add(self):
        complete = {"ngspice": complete_table(self.ngspice_desc())}
        for traits in (None, {}, {"netlist": "skidl"}):
            tables = {**complete, **(self.completing("netlist", "skidl") if traits else {})}
            text = self.toml(traits=traits, tables=tables)
            with self.subTest(traits=traits):
                detail, words = self.refusal(text)
                self.assert_names_the_file(detail, text)
                self.assertIn("eda.ngspice", detail)
                self.assertIn("[eda.traits]", words)
                self.assertIn(trait_words("sim", "ngspice"), words)

    def test_two_decks_sharing_a_stem_are_refused_naming_both(self):
        first, second = "sim/top/rc.cir", "sim/bottom/rc.cir"
        for rel in (first, second):
            Path(self.project, rel).parent.mkdir(parents=True, exist_ok=True)
            Path(self.project, rel).write_text("* deck\n.end\n", encoding="utf-8")
        text = self.decks({"deck": first}, {"deck": second})
        _detail, words = self.assert_refused_naming_the_decks(text, first, second)
        self.assertIn(DECKS, words)

    def test_a_deck_key_equal_to_a_targets_key_is_refused_naming_both(self):
        text = (f'[targets."{DECK_KEY}"]\nframework = "eda-pytest"\n'
                f'paths = ["{FIXTURE_DIR}"]\n\n' + self.decks({"deck": FIXTURE_CIR}))
        detail, words = self.refusal(text)
        self.assert_names_the_file(detail, text)
        self.assertIn(DECK_KEY, detail)
        for name in ("[targets.", DECKS, FIXTURE_CIR):
            self.assertIn(name, words, f"the refusal names {name!r}")

    def test_decks_leave_the_pytest_gate_and_board_entries_read_as_before(self):
        self.ngspice_desc()
        targets = (f'[targets."unit"]\nframework = "eda-pytest"\npaths = ["{FIXTURE_DIR}"]\n\n'
                   f'[targets."integration/net"]\nframework = "eda-gate"\n'
                   f'script = "{FIXTURE_FILE}"\n'
                   f'stream = {toml_value(GATE_STREAM)}\n\n')
        tables = {"perfboard": {"boards": [{"document": FIXTURE_PERF,
                                            "results": FIXTURE_RESULTS}]},
                  "ngspice": {"decks": [{"deck": FIXTURE_CIR,
                                         "meas": {SAMPLE_MEAS_NAMES[0]: {"max": 5}}}]}}
        text = targets + self.toml(traits={"layout": "perfboard", "sim": "ngspice"},
                                   tables=tables)
        self.assertEqual(self.entries(text),
                         [("integration/net", "integration", "eda-gate"),
                          (DECK_KEY, "integration", NGSPICE_FRAMEWORK),
                          (BOARD_KEY, "module", RETIRED_PERFBOARD),
                          ("unit", "unit", "eda-pytest")])


class TheEdaRetiredFrameworksAgreeWithTheSchemaTest(_EdaTablesCase):
    """Each framework the schema's eda entry states as `retired` stays
    reserved for eda, is no value a `[targets]` entry may name, and a
    `[targets.*]` entry naming it -- bare, as it was declared, or beside a
    complete new declaration -- is refused naming its new home and the trait
    to add."""

    OLD_KEY = "module/layout"

    def test_the_retired_perfboard_framework_stays_reserved_and_is_no_entry_value(self):
        retired = retired_frameworks(self.entry_desc("eda"))
        self.assertIn(RETIRED_PERFBOARD, retired,
                      "the schema's eda entry states no retired eda-perfboard")
        self.assertIn(RETIRED_PERFBOARD, self.schema["reserved_frameworks"]["eda"])
        values = self.entry_desc("eda")["fields"]["framework"]["values"]
        self.assertNotIn(RETIRED_PERFBOARD, values)
        self.assertEqual(schema_verdict(self.schema, "eda", {"framework": RETIRED_PERFBOARD}),
                         REFUSED)

    def test_each_retired_framework_is_refused_naming_its_new_home_and_the_trait_to_add(self):
        retired = retired_frameworks(self.entry_desc("eda"))
        self.assertIn(RETIRED_PERFBOARD, retired,
                      "the schema's eda entry states no retired eda-perfboard")
        for framework, home in retired.items():
            (trait,) = home["trait"].items()
            desc = self.sub_table(home["table"])
            new_home = declare_words(self.table(), home["table"], desc)
            complete = self.completing(*trait)
            self.assertIn(home["table"], complete,
                          f"the trait {trait!r} does not name {home['table']!r}")
            old = {"framework": framework}
            for body in (old, {**PERFBOARD_ENTRY, **old}):
                entry = (f"[targets.{toml_key_words(self.OLD_KEY)}]\n"
                         + "".join(f"{k} = {toml_value(v)}\n" for k, v in body.items()))
                for beside in ("", self.toml(traits=dict([trait]), tables=complete)):
                    text = f"{entry}\n{beside}"
                    with self.subTest(framework=framework, entry=_short(body),
                                      beside=bool(beside)):
                        detail, words = self.refusal(text)
                        self.assertIn(self.OLD_KEY, detail)
                        self.assertIn(framework, detail)
                        self.assert_names_the_file(detail, text)
                        self.assertIn(new_home, words)
                        self.assertIn(trait_words(*trait), words)


def toml_key_words(key):
    """A `[targets]` key as crucible.toml writes it: quoted."""
    return f'"{key}"'


if __name__ == "__main__":
    unittest.main()
