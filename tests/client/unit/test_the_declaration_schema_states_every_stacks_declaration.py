"""The declaration schema (`clients/crucible-declaration.schema.json`) states
every stack's declaration as the clients accept it, and the writer's rule.

The schema is a plain JSON descriptor: an integer `version`, a description
saying it is not a JSON Schema, and a `stacks` map naming bun, rust, arduino,
maven, python, go and eda. For each stack it states where the declaration lives, how an
entry's key is formed, each field (allowed values in one of four forms,
default, whether it is required, cross-field rules), whether an entry is open,
the refused fields (entry level, and bun's package level), the stack's own
table (`[bun] package_dir`, `[python] runner`), the shape and parse rules and
the reserved frameworks. It also states the skip rule the `[targets]` readers
follow, and the rule a writer follows across schema versions.

These tests pin the CONTENT: each value is the vocabulary the clients accept
today, so the schema cannot under- or over-state it. The companion module
`test_the_clients_agree_with_the_declaration_schema` drives the clients with
entries generated from it. The descriptor vocabulary is documented in
`tests/client/declaration_schema_harness.py`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_the_declaration_schema_states_every_stacks_declaration
"""

import unittest

from tests.client.declaration_schema_harness import STACKS, load_schema

BUN_FRAMEWORKS = ["bun-test", "vitest", "playwright", "playwright-bdd"]
# The schema's `version` before the bun gate exempted the entry marked
# `"test": true` (read from `develop`'s `clients/crucible-declaration.schema.json`
# when that exemption was written). The exemption made it one more: a reader
# computing the gate rule from the earlier version would refuse that entry.
VERSION_BEFORE_THE_MARKED_ENTRY_EXEMPTION = 2
# The schema's `version` before it named eda, in the vocabulary that states it
# (a list form, a path that exists with an optional node id, an executable
# file, a key's tiers and label, an entry-level `frameworkless`). A reader of
# the earlier version meets forms it does not know, so it is one more.
VERSION_BEFORE_THE_EDA_VOCABULARY = 3
# The schema's `version` before it named eda's second framework, `eda-gate`,
# in the vocabulary that states it (a `when` rule that `excludes` and
# `refused` fields for one framework value, and a path naming an existing
# file with a suffix). A reader of the earlier version meets forms it does not
# know, so it is one more.
VERSION_BEFORE_THE_EDA_GATE_VOCABULARY = 4
# The schema's `version` before eda's own table stated `erc`, the SKiDL
# scripts an eda project's `check` runs. The field is written in forms the
# schema already had, but a reader of the earlier version would not know an
# eda project may declare it, so it is one more.
VERSION_BEFORE_THE_EDA_ERC_FIELD = 5
# The schema's `version` before it named eda's third framework,
# `eda-perfboard`, in the vocabulary that states it (a path naming a
# directory that may not exist yet, and a positive number). A reader of the
# earlier version meets forms it does not know, so it is one more.
VERSION_BEFORE_THE_EDA_PERFBOARD_VOCABULARY = 6
# The schema's `version` before eda's table became a capability map and its
# tools' tables, in the forms that state them (a sub-table under `tables`, a
# capability `map`, the agreement `named_by`, a `retired` field naming its new
# home, and a `closed` table). A reader of the earlier version meets forms it
# does not know, and `[eda] erc` is retired, so it is one more.
VERSION_BEFORE_THE_EDA_CAPABILITY_MAP = 7
# The schema's `version` before the capability map named `drc` -> `kicad`
# and its tool table `[eda.kicad]` (`pcb`, `sch`). A reader of the earlier
# version does not know an eda project may declare them, so it is one more.
VERSION_BEFORE_THE_DRC_CAPABILITY = 8
# The schema's `version` before `[eda.skidl]` and `[eda.kicad]` took `env`, in
# a form the schema did not have (a mapping of names to strings). A reader of
# the earlier version meets a form it does not know, so it is one more.
VERSION_BEFORE_THE_TOOL_ENV = 9
# The schema's `version` before `[eda.skidl]` took `netlists`, the `.net`
# files its scripts write. The field is written in a form the schema already
# had, but a reader of the earlier version would not know an eda project may
# declare it, so it is one more.
VERSION_BEFORE_THE_SKIDL_NETLISTS = 10
# The schema's `version` before the capability map named `sim` -> `ngspice`
# and its tool table `[eda.ngspice]` (an array of decks, each a `.cir` deck
# and its measurements' bounds, beside the table's own `env`), in forms the
# schema did not have (a finite number of any sign, a mapping of names to
# bounds, a bounds table, a sub-table inside an array element, and fields an
# array table holds beside its array). A reader of the earlier version meets
# forms it does not know, so it is one more.
VERSION_BEFORE_THE_NGSPICE_DECKS = 11
# What a tool table's `env` allows: a table of names to strings, each name
# matching the pattern and none of the protected names or patterns (a `*`
# ends a prefix), each value a string.
EDA_TOOL_ENV_VALUES = {"mapping": {
    "names": "[A-Za-z_][A-Za-z0-9_]*",
    "protected": ["PATH", "HOME", "DOCKER_HOST", "XDG_*", "LD_*", "PYTHON*",
                  "CRUCIBLE_*", "HERMETIC_*", "EDA_CRUCIBLE_*", "QT_QPA_PLATFORM",
                  "DISPLAY", "WAYLAND_DISPLAY", "SANDESH_PROJECT", "SANDESH_ADDRESS",
                  "WORKFLOW_ORCHESTRATOR", "PROJECT_TOKEN", "PROJECT_STACKS",
                  "KNOWLEDGE_CATEGORY"],
    "values": "string"}}
# What `[eda.skidl] scripts` allows: a non-empty list of paths, each naming an
# existing `.py` file (relative to the project dir, or absolute).
EDA_SKIDL_SCRIPTS_VALUES = {"list": {"min": 1,
                                     "items": {"path": {"is": "file", "suffix": ".py"}}}}
# What `[eda.skidl] netlists` allows: a non-empty list of paths, each naming
# an existing `.net` file (relative to the project dir, or absolute).
EDA_SKIDL_NETLISTS_VALUES = {"list": {"min": 1,
                                      "items": {"path": {"is": "file", "suffix": ".net"}}}}
# The capability map: `netlist` names SKiDL, `layout` Perfboard Studio, `drc`
# KiCad and `sim` ngspice, each with its own table.
EDA_CAPABILITIES = {"netlist", "layout", "drc", "sim"}
EDA_MAP = {"netlist": ["skidl"], "layout": ["perfboard"], "drc": ["kicad"],
           "sim": ["ngspice"]}
# What a deck (`[[eda.ngspice.decks]]`) holds: its `.cir` deck, and its
# measurements' bounds -- a mapping of names (no whitespace, no `=`, never
# `runs` in any case, none equal to another once lowercased) to a bounds
# table of `min` and `max`, each a finite number of any sign.
FINITE_NUMBER_FORM = {"number": {"finite": True}}
NGSPICE_DECK_VALUES = {
    "deck": {"path": {"is": "file", "suffix": ".cir"}},
    "meas": {"mapping": {"names": "[^\\s=]+",
                         "reserved": ["runs"],
                         "distinct": "lowercased",
                         "values": {"bounds": {"keys": ["min", "max"],
                                               "items": FINITE_NUMBER_FORM}}}},
}
# What each `[eda.kicad]` list's items are: a path naming an existing file
# with the field's KiCad suffix (relative to the project dir, or absolute).
EDA_KICAD_ITEMS = {"pcb": {"path": {"is": "file", "suffix": ".kicad_pcb"}},
                   "sch": {"path": {"is": "file", "suffix": ".kicad_sch"}}}
# eda's reserved frameworks: the two a `[targets]` entry may name, and the
# retired `eda-perfboard`, kept reserved so every other reader skips it.
EDA_FRAMEWORKS = ["eda-pytest", "eda-gate", "eda-perfboard"]
EDA_TARGET_FRAMEWORKS = ["eda-pytest", "eda-gate"]
RETIRED_PERFBOARD = "eda-perfboard"
# The two forms the perfboard vocabulary adds: a path, relative to the project
# dir or absolute, naming a directory that may not exist yet; and a number
# greater than zero.
OPTIONAL_DIRECTORY_FORM = {"path": {"is": "directory", "exists": "optional"}}
POSITIVE_NUMBER_FORM = {"number": {"above": 0}}
# A board's fields (`[[eda.perfboard.boards]]`) and what each allows: the
# `.perf` document, the results directory, the optional height limit and the
# optional `.net` netlist its layout was imported from (the `path` form
# `[eda.skidl] netlists` takes for each item).
PERFBOARD_VALUES = {
    "document": {"path": {"is": "file", "suffix": ".perf"}},
    "results": OPTIONAL_DIRECTORY_FORM,
    "height_limit_mm": POSITIVE_NUMBER_FORM,
    "netlist": {"path": {"is": "file", "suffix": ".net"}},
}
# The board's fields a board may leave out.
OPTIONAL_BOARD_FIELDS = ("height_limit_mm", "netlist")
GATE_STREAM_FIELDS = {"codec": ["crucible-events"], "path": ["env:CRUCIBLE_STREAM"]}
EDA_TIERS = ["unit", "module", "integration", "e2e", "bdd"]
RESERVED = {
    "bun": BUN_FRAMEWORKS,
    "rust": ["nextest"],
    "python": ["pytest", "unittest"],
    "maven": ["surefire"],
    "arduino": ["arduino-native"],
    "go": ["go-test"],
    "eda": EDA_FRAMEWORKS,
}


class _SchemaCase(unittest.TestCase):

    def setUp(self):
        self.schema = load_schema(self)
        self.stacks = self.schema.get("stacks") or {}

    def entry(self, stack):
        self.assertIn(stack, sorted(self.stacks), f"the schema names no {stack} stack")
        return self.stacks[stack]["entry"]

    def field(self, stack, name):
        return self.entry(stack)["fields"][name]


class TheSchemaIsAVersionedPlainDescriptorTest(_SchemaCase):

    def test_the_version_is_an_integer_starting_at_one(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreaterEqual(int(str(version)), 1)

    def test_the_version_is_past_the_one_before_the_gate_exempted_the_marked_entry(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_MARKED_ENTRY_EXEMPTION)

    def test_the_version_is_past_the_one_before_the_schema_learned_the_eda_vocabulary(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_EDA_VOCABULARY)

    def test_the_version_is_past_the_one_before_the_schema_learned_the_eda_gate_vocabulary(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_EDA_GATE_VOCABULARY)

    def test_the_version_is_past_the_one_before_the_eda_table_stated_erc(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_EDA_ERC_FIELD)

    def test_the_version_is_past_the_one_before_the_schema_learned_the_eda_perfboard_vocabulary(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_EDA_PERFBOARD_VOCABULARY)

    def test_the_version_is_past_the_one_before_the_eda_table_became_a_capability_map(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_EDA_CAPABILITY_MAP)

    def test_the_version_is_past_the_one_before_the_map_named_drc_and_its_kicad_table(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_DRC_CAPABILITY)

    def test_the_version_is_past_the_one_before_the_skidl_and_kicad_tables_took_env(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_TOOL_ENV)

    def test_the_version_is_past_the_one_before_the_skidl_table_took_its_netlists(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_SKIDL_NETLISTS)

    def test_the_version_is_past_the_one_before_the_map_named_sim_and_its_ngspice_table(self):
        version = self.schema.get("version")
        self.assertIs(type(version), int, f"version is {version!r}, not an integer")
        self.assertGreater(int(str(version)), VERSION_BEFORE_THE_NGSPICE_DECKS)

    def test_the_description_states_the_finite_number_bounds_and_array_table_fields_forms(self):
        description = str(self.schema.get("description", ""))
        for form in ('{"number": {"finite": true}}', '{"bounds": {"keys": '):
            with self.subTest(form=form):
                self.assertIn(form, description,
                              f"the description does not state the form {form}")
        for word in ("finite", "bounds", "keys", "reserved", "distinct", "lowercased",
                     "table_fields"):
            with self.subTest(word=word):
                self.assertTrue(f'"{word}"' in description or f"`{word}`" in description,
                                f"the description does not name the form `{word}`")

    def test_the_description_states_the_mapping_of_names_to_strings(self):
        description = str(self.schema.get("description", ""))
        self.assertIn('{"mapping": {"names": ', description,
                      "the description does not state the mapping form")
        for word in ("mapping", "names", "protected", "string"):
            with self.subTest(word=word):
                self.assertTrue(f'"{word}"' in description or f"`{word}`" in description,
                                f"the description does not name the form `{word}`")

    def test_the_description_states_each_form_of_the_capability_map_and_its_tables(self):
        description = str(self.schema.get("description", ""))
        for word in ("tables", "map", "named_by", "retired", "closed", "array"):
            with self.subTest(word=word):
                self.assertTrue(f'"{word}"' in description or f"`{word}`" in description,
                                f"the description does not name the form `{word}`")

    def test_the_description_states_the_optional_directory_and_the_positive_number_forms(self):
        description = str(self.schema.get("description", ""))
        for form in ('{"path": {"is": "directory", "exists": "optional"}}',
                     '{"number": {"above": 0}}'):
            with self.subTest(form=form):
                self.assertIn(form, description,
                              f"the description does not state the form {form}")
        self.assertIn("may not exist", description)
        for word in ("directory", "optional", "number", "above"):
            with self.subTest(word=word):
                self.assertTrue(f'"{word}"' in description or f"`{word}`" in description,
                                f"the description does not name the form `{word}`")

    def test_the_description_states_each_form_of_the_eda_gate_vocabulary(self):
        description = str(self.schema.get("description", ""))
        for word in ("when", "excludes", "refused", "suffix"):
            with self.subTest(word=word):
                self.assertTrue(f'"{word}"' in description or f"`{word}`" in description,
                                f"the description does not name the form `{word}`")
        self.assertIn('{"path": {"is": "file", "suffix": ".py"}}', description)

    def test_the_description_states_a_sub_tables_at_least_one_of_form(self):
        description = str(self.schema.get("description", ""))
        self.assertIn('{"one_of": [<field>, ...]}', description,
                      "the description does not state a sub-table's one_of form")
        self.assertIn("at least one of", description)

    def test_the_description_states_each_form_of_the_eda_vocabulary(self):
        description = str(self.schema.get("description", ""))
        for word in ("list", "min", "items", "exists", "node_id", "executable",
                     "tiers", "label", "frameworkless"):
            with self.subTest(word=word):
                self.assertTrue(f'"{word}"' in description or f"`{word}`" in description,
                                f"the description does not name the form `{word}`")

    def test_the_description_says_it_is_not_a_json_schema(self):
        description = self.schema.get("description")
        self.assertIsInstance(description, str)
        self.assertIn("not a json schema", str(description).lower())
        self.assertNotIn("$schema", self.schema)

    def test_the_stacks_map_names_exactly_the_seven_stacks(self):
        self.assertEqual(len(STACKS), 7)
        self.assertEqual(set(self.stacks), set(STACKS))


class EachStackStatesWhereItsDeclarationLivesTest(_SchemaCase):

    def test_each_stack_names_its_file_and_table(self):
        expected = {
            "bun": {"file": "package.json", "table": "crucible.targets"},
            "rust": {"file": "crucible.toml", "table": "targets.<key>"},
            "arduino": {"file": "crucible.toml", "table": "targets.<key>"},
            "maven": {"file": "crucible.toml", "table": "targets.<key>"},
            "python": {"file": "crucible.toml", "table": "python"},
            "go": {"file": "crucible.toml", "table": "go"},
            "eda": {"file": "crucible.toml", "table": "targets.<key>"},
        }
        for stack, location in expected.items():
            with self.subTest(stack=stack):
                self.assertIn(stack, sorted(self.stacks))
                self.assertEqual(self.stacks[stack]["location"], location)

    def test_python_declares_no_targets_entry(self):
        self.assertIsNone(self.stacks["python"]["entry"])

    def test_go_declares_no_targets_entry(self):
        self.assertIn("entry", self.stacks["go"])
        self.assertIsNone(self.stacks["go"]["entry"])

    def test_each_targets_stack_states_how_its_key_is_formed(self):
        self.assertEqual(self.entry("bun")["key"]["form"], "script")
        self.assertEqual(self.entry("rust")["key"]["form"], "profile")
        self.assertEqual(self.entry("arduino")["key"]["form"], "dir/target")
        self.assertEqual(self.entry("arduino")["key"]["dir_default"], "tests/native")
        self.assertEqual(self.entry("maven")["key"]["form"], "tier")
        self.assertIn("eda", sorted(self.stacks))
        self.assertEqual(self.entry("eda")["key"]["form"], "tier[/label]")

    def test_eda_states_its_description_and_a_key_of_a_tier_and_an_optional_label(self):
        self.assertIn("eda", sorted(self.stacks))
        self.assertIsInstance(self.stacks["eda"].get("description"), str)
        key = self.entry("eda")["key"]
        self.assertEqual(key["tiers"], EDA_TIERS)
        self.assertEqual(key["label"], "non-empty")
        self.assertIsInstance(key.get("description"), str)

    def test_bun_states_the_gates_key_rule_for_a_non_bun_test_entry(self):
        gate = self.entry("bun")["key"]["gate"]
        self.assertEqual(gate["template"], "test:<tier>")
        self.assertEqual(gate["exempt"], ["bun-test"])
        self.assertEqual(gate["in"], "scripts")

    def test_bun_states_the_test_marker_true_only_on_one_entry_at_most(self):
        marker = self.entry("bun")["key"]["marker"]
        self.assertEqual(marker["field"], "test")
        self.assertEqual(marker["values"], [True])
        self.assertIs(marker["values"][0], True)
        self.assertEqual(marker["at_most"], 1)
        self.assertEqual(marker["script"], "present-with-body")
        self.assertEqual(marker["entry_not_a_table"], "skipped")


class EachStacksFieldsAreStatedExactlyTest(_SchemaCase):

    def test_every_field_descriptor_states_its_default_and_whether_required(self):
        def walk(where, fields):
            for name, desc in fields.items():
                with self.subTest(field=f"{where}.{name}"):
                    self.assertIn("default", desc)
                    self.assertIsInstance(desc.get("required"), bool)
                if "fields" in desc:
                    walk(f"{where}.{name}", desc["fields"])
        for stack in STACKS:
            self.assertIn(stack, sorted(self.stacks), f"the schema names no {stack} stack")
            entry = self.stacks[stack]["entry"]
            if entry is not None:
                walk(stack, entry["fields"])
            table = self.stacks[stack].get("stack_table")
            if table is not None:
                walk(f"{stack}.table", table["fields"])
                for name, sub in (table.get("tables") or {}).items():
                    walk(f"{stack}.table.{name}", sub.get("fields") or {})
                    walk(f"{stack}.table.{name}.table_fields", sub.get("table_fields") or {})

    def test_bun_fields_and_their_values(self):
        fields = self.entry("bun")["fields"]
        self.assertEqual(set(fields), {"framework", "stream", "junit", "console", "coverage"})
        self.assertEqual(fields["framework"]["values"], BUN_FRAMEWORKS)
        self.assertIs(fields["framework"]["required"], True)
        self.assertEqual(set(fields["stream"]["fields"]), {"codec", "path"})
        self.assertEqual(fields["stream"]["fields"]["codec"]["values"],
                         {"board-listed": "codecs.stream"})
        self.assertEqual(fields["stream"]["fields"]["path"]["values"], ["env:CRUCIBLE_STREAM"])
        self.assertEqual(fields["junit"]["values"], {"pattern": ["flag", "env:<VAR>"]})
        self.assertEqual(fields["console"]["values"], {"board-listed": "codecs.view"})
        self.assertEqual(fields["coverage"]["values"], ["lcov"])
        for name in ("stream", "junit", "console", "coverage"):
            with self.subTest(field=name):
                self.assertIs(fields[name]["required"], False)

    def test_rust_fields_default_to_the_nextest_entry(self):
        fields = self.entry("rust")["fields"]
        self.assertEqual(set(fields), {"framework", "stream"})
        self.assertEqual(fields["framework"]["values"], ["nextest"])
        self.assertEqual(fields["framework"]["default"], "nextest")
        self.assertIs(fields["framework"]["required"], False)
        self.assertEqual(fields["stream"]["default"], {"codec": "nextest", "path": "stdout"})
        self.assertEqual(fields["stream"]["fields"]["codec"]["values"], ["nextest"])
        self.assertEqual(fields["stream"]["fields"]["path"]["values"], ["stdout"])

    def test_arduino_fields_are_all_required(self):
        fields = self.entry("arduino")["fields"]
        self.assertEqual(set(fields), {"framework", "stream"})
        self.assertEqual(fields["framework"]["values"], ["arduino-native"])
        self.assertIs(fields["framework"]["required"], True)
        self.assertIs(fields["stream"]["required"], True)
        stream = fields["stream"]["fields"]
        self.assertEqual(stream["codec"]["values"], ["crucible-events"])
        self.assertEqual(stream["path"]["values"], ["env:CRUCIBLE_STREAM"])
        self.assertIs(stream["codec"]["required"], True)
        self.assertIs(stream["path"]["required"], True)

    def test_maven_fields_are_all_required(self):
        fields = self.entry("maven")["fields"]
        self.assertEqual(set(fields), {"framework", "console"})
        self.assertEqual(fields["framework"]["values"], ["surefire"])
        self.assertEqual(fields["console"]["values"], ["surefire-console"])
        self.assertIs(fields["framework"]["required"], True)
        self.assertIs(fields["console"]["required"], True)

    def test_eda_fields_are_framework_paths_script_and_stream(self):
        self.assertIn("eda", sorted(self.stacks))
        fields = self.entry("eda")["fields"]
        self.assertEqual(set(fields), {"framework", "paths", "script", "stream"})
        self.assertEqual(fields["framework"]["values"], EDA_TARGET_FRAMEWORKS)
        self.assertIsNone(fields["framework"]["default"])
        self.assertIs(fields["framework"]["required"], True)
        self.assertEqual(fields["paths"]["values"],
                         {"list": {"min": 1, "items": {"path": {"exists": True,
                                                                  "node_id": "::"}}}})
        self.assertEqual(fields["script"]["values"],
                         {"path": {"is": "file", "suffix": ".py"}})
        stream = fields["stream"]["fields"]
        self.assertEqual({name: sub["values"] for name, sub in stream.items()},
                         GATE_STREAM_FIELDS)
        for name, sub in stream.items():
            with self.subTest(subfield=name):
                self.assertIsNone(sub["default"])
                self.assertIs(sub["required"], True)
        # Each is required by its framework's rule, never by the field alone.
        for name in ("paths", "script", "stream"):
            with self.subTest(field=name):
                self.assertIsNone(fields[name]["default"])
                self.assertIs(fields[name]["required"], False)
                self.assertIsInstance(fields[name].get("description"), str)

    def test_eda_states_a_rule_for_each_of_its_frameworks(self):
        when = self.field("eda", "framework").get("when") or {}
        self.assertEqual(sorted(when), sorted(EDA_TARGET_FRAMEWORKS))

        def forbidden(rule):
            return sorted([*rule.get("excludes", []), *rule.get("refused", [])])

        self.assertEqual(when["eda-pytest"].get("requires"), {"paths": True})
        self.assertEqual(forbidden(when["eda-pytest"]),
                         ["document", "height_limit_mm", "netlist", "results", "script",
                          "stream"])
        self.assertEqual(when["eda-gate"].get("requires"), {"script": True, "stream": True})
        self.assertEqual(forbidden(when["eda-gate"]),
                         ["console", "coverage", "document", "height_limit_mm", "junit",
                          "netlist", "paths", "results"])
        for framework, rule in when.items():
            with self.subTest(framework=framework):
                self.assertEqual(set(rule) - {"requires", "excludes", "refused"}, set())

    def test_a_board_field_beside_eda_pytest_or_eda_gate_is_refused_as_unlisted(self):
        when = self.field("eda", "framework").get("when") or {}
        # The board's fields are no longer the entry's: each pytest and gate
        # rule `refused` them, as fields the entry does not list.
        for framework in ("eda-pytest", "eda-gate"):
            with self.subTest(framework=framework):
                refused = when.get(framework, {}).get("refused", [])
                for name in PERFBOARD_VALUES:
                    self.assertIn(name, refused,
                                  f"{framework}'s rule does not refuse `{name}`")

    def test_the_eda_perfboard_framework_is_retired_naming_the_boards_and_the_layout_trait(self):
        framework = self.field("eda", "framework")
        self.assertNotIn(RETIRED_PERFBOARD, framework["values"])
        retired = (framework.get("retired") or {}).get(RETIRED_PERFBOARD) or {}
        self.assertEqual({k: retired.get(k) for k in ("table", "trait")},
                         {"table": "perfboard", "trait": {"layout": "perfboard"}},
                         f"retired={framework.get('retired')!r}")
        self.assertIsInstance(retired.get("description"), str)
        self.assertIn("[[eda.perfboard.boards]]", str(retired.get("description")))

    def test_eda_skips_a_frameworkless_entry_and_refuses_no_field(self):
        self.assertIn("eda", sorted(self.stacks))
        self.assertEqual(self.entry("eda")["frameworkless"], "skipped")
        self.assertEqual(self.entry("eda")["refused"], [])

    def test_no_older_stack_states_frameworkless(self):
        for stack in ("bun", "rust", "arduino", "maven"):
            with self.subTest(stack=stack):
                self.assertNotIn("frameworkless", self.entry(stack))

    def test_every_targets_entry_is_open(self):
        for stack in ("bun", "rust", "arduino", "maven", "eda"):
            with self.subTest(stack=stack):
                self.assertIs(self.entry(stack)["open"], True)

    def test_every_stream_table_keeps_a_subfield_it_does_not_list(self):
        for stack in ("bun", "rust", "arduino", "eda"):
            with self.subTest(stack=stack):
                self.assertIn("stream", self.entry(stack)["fields"],
                              f"{stack} lists no `stream` field")
                stream = self.field(stack, "stream")
                self.assertEqual(set(stream["fields"]), {"codec", "path"})
                self.assertIs(stream.get("open"), True,
                              f"{stack}'s `stream` does not state it is open")

    def test_maven_has_no_stream_table_to_state_open(self):
        self.assertNotIn("stream", self.entry("maven")["fields"])
        self.assertIn("stream", self.entry("maven")["refused"])

    def test_each_stack_names_its_refused_entry_fields(self):
        self.assertEqual(self.entry("bun")["refused"], [])
        self.assertEqual(self.entry("rust")["refused"], ["junit", "console", "coverage"])
        self.assertEqual(self.entry("arduino")["refused"], ["junit", "console", "coverage"])
        self.assertEqual(self.entry("maven")["refused"], ["junit", "stream", "coverage"])

    def test_bun_names_its_refused_package_level_keys(self):
        package = self.stacks["bun"]["package"]
        self.assertEqual(package["file"], "package.json")
        self.assertEqual(package["refused"], ["crucible.reportPath", "crucible.rawReport",
                                              "crucible.testScript"])


class BunsCrossFieldRulesAreStatedTest(_SchemaCase):

    def test_exactly_one_of_stream_and_junit(self):
        fields = self.entry("bun")["fields"]
        self.assertEqual(set(self.entry("bun")["requires"]["one_of"]), {"stream", "junit"})
        self.assertIn("junit", fields["stream"]["excludes"])
        self.assertIn("stream", fields["junit"]["excludes"])

    def test_console_only_on_a_junit_entry(self):
        console = self.field("bun", "console")
        self.assertEqual(console["requires"], {"junit": True})

    def test_bun_console_only_with_bun_test(self):
        console = self.field("bun", "console")
        self.assertEqual(console["when"], {"bun-console": {"requires": {"framework": ["bun-test"]}}})

    def test_coverage_only_lcov_on_a_junit_flag_bun_test_entry(self):
        coverage = self.field("bun", "coverage")
        self.assertEqual(coverage["requires"], {"junit": ["flag"], "framework": ["bun-test"]})


class EachStackTableIsStatedTest(_SchemaCase):

    def test_bun_package_dir_is_a_run_time_path_holding_package_json(self):
        table = self.stacks["bun"]["stack_table"]
        self.assertEqual((table["file"], table["table"]), ("crucible.toml", "bun"))
        self.assertEqual(set(table["fields"]), {"package_dir"})
        self.assertEqual(table["fields"]["package_dir"]["values"],
                         {"path": {"holds": "package.json"}})
        self.assertIs(table["fields"]["package_dir"]["required"], False)

    def test_python_runner_is_unittest_by_default_or_pytest_and_a_flag_overrides_it(self):
        table = self.stacks["python"]["stack_table"]
        self.assertEqual((table["file"], table["table"]), ("crucible.toml", "python"))
        runner = table["fields"]["runner"]
        self.assertEqual(sorted(runner["values"]), ["pytest", "unittest"])
        self.assertEqual(runner["default"], "unittest")
        self.assertIs(runner["required"], False)
        self.assertEqual(runner["overridden_by"], "--runner")

    def test_go_module_dir_is_a_run_time_path_holding_go_mod(self):
        table = self.stacks["go"]["stack_table"]
        self.assertEqual((table["file"], table["table"]), ("crucible.toml", "go"))
        self.assertEqual(set(table["fields"]), {"module_dir"})
        module_dir = table["fields"]["module_dir"]
        self.assertEqual(module_dir["values"], {"path": {"holds": "go.mod"}})
        self.assertIs(module_dir["required"], False)
        self.assertIsNone(module_dir["default"])

    def test_eda_python_is_an_executable_file_a_flag_then_a_variable_override(self):
        self.assertIn("eda", sorted(self.stacks))
        table = self.stacks["eda"]["stack_table"]
        self.assertEqual((table["file"], table["table"]), ("crucible.toml", "eda"))
        self.assertEqual(set(table["fields"]), {"python"})
        python = table["fields"]["python"]
        self.assertEqual(python["values"], {"path": {"is": "executable"}})
        self.assertIsNone(python["default"])
        self.assertIs(python["required"], False)
        self.assertEqual(python["overridden_by"], "--python, then $EDA_CRUCIBLE_PYTHON")
        self.assertIsInstance(python.get("description"), str)
        self.assertEqual(table["shape"], {"table_not_a_table": "refused",
                                          "file_does_not_parse": "refused"})

    def eda_tables(self):
        self.assertIn("eda", sorted(self.stacks))
        tables = self.stacks["eda"]["stack_table"].get("tables")
        self.assertIsInstance(tables, dict, "the eda table states no `tables`")
        return tables or {}

    def test_eda_is_a_closed_table_holding_the_traits_skidl_perfboard_kicad_and_ngspice_tables(self):
        table = self.stacks["eda"]["stack_table"]
        self.assertIs(table.get("closed"), True, "the eda table is not closed")
        tables = self.eda_tables()
        self.assertEqual(set(tables), {"traits", "skidl", "perfboard", "kicad", "ngspice"},
                         f"the eda table's own tables are {sorted(tables)!r}")

    def test_eda_traits_maps_netlist_layout_drc_and_sim_each_to_its_tool(self):
        traits = self.eda_tables().get("traits") or {}
        self.assertEqual(traits.get("map"), EDA_MAP, f"traits={traits!r}")
        self.assertEqual(list(traits.get("map") or {}), ["netlist", "layout", "drc", "sim"],
                         "the vocabulary is stated netlist, layout, drc, then sim")

    def test_eda_ngspice_is_an_array_of_decks_named_by_sim_ngspice_beside_its_env(self):
        ngspice = self.eda_tables().get("ngspice") or {}
        self.assertEqual(ngspice.get("named_by"), {"sim": "ngspice"}, f"ngspice={ngspice!r}")
        self.assertEqual(ngspice.get("array"), "decks", f"ngspice={ngspice!r}")
        self.assertIs(ngspice.get("closed"), True, f"ngspice={ngspice!r}")
        self.assertIsInstance(ngspice.get("description"), str)
        fields = ngspice.get("fields") or {}
        self.assertEqual(list(fields), list(NGSPICE_DECK_VALUES))
        for name, values in NGSPICE_DECK_VALUES.items():
            with self.subTest(field=name):
                desc = fields.get(name) or {}
                self.assertEqual(desc.get("values"), values)
                self.assertIn("default", desc, f"`{name}` states its default")
                self.assertIsNone(desc.get("default"))
                # A deck needs its deck; its bounds are optional.
                self.assertIs(desc.get("required"), name == "deck")
                self.assertIsInstance(desc.get("description"), str)
        own = ngspice.get("table_fields") or {}
        self.assertEqual(list(own), ["env"], f"[eda.ngspice] itself holds env; {ngspice!r}")
        env = own.get("env") or {}
        self.assertEqual(env.get("values"), EDA_TOOL_ENV_VALUES, f"{env!r}")
        self.assertIn("default", env, "`env` states its default")
        self.assertIsNone(env.get("default"))
        self.assertIs(env.get("required"), False, f"{env!r}")
        self.assertIsInstance(env.get("description"), str)

    def test_eda_kicad_is_named_by_drc_kicad_closed_and_holds_pcb_and_sch(self):
        kicad = self.eda_tables().get("kicad") or {}
        self.assertEqual(kicad.get("named_by"), {"drc": "kicad"}, f"kicad={kicad!r}")
        self.assertIs(kicad.get("closed"), True, f"kicad={kicad!r}")
        self.assertNotIn("array", kicad, f"[eda.kicad] is one table; {kicad!r}")
        self.assertIsInstance(kicad.get("description"), str)
        fields = kicad.get("fields") or {}
        self.assertEqual(set(fields), {"pcb", "sch", "env"})
        for name, items in EDA_KICAD_ITEMS.items():
            with self.subTest(field=name):
                desc = fields.get(name) or {}
                values = desc.get("values") or {}
                self.assertIn("list", values, f"`{name}` is a list; {desc!r}")
                self.assertEqual((values.get("list") or {}).get("items"), items,
                                 f"`{name}`'s items; {desc!r}")
                self.assertIn("default", desc, f"`{name}` states its default")
                self.assertIsNone(desc.get("default"))
                # Either list may be declared alone: neither is required on
                # its own.
                self.assertIs(desc.get("required"), False, f"{desc!r}")
                self.assertIsInstance(desc.get("description"), str)

    def test_eda_skidl_and_kicad_each_state_env_as_an_optional_mapping(self):
        for name in ("skidl", "kicad"):
            with self.subTest(table=name):
                fields = (self.eda_tables().get(name) or {}).get("fields") or {}
                self.assertIn("env", fields, f"[eda.{name}] lists no `env`")
                env = fields.get("env") or {}
                self.assertEqual(env.get("values"), EDA_TOOL_ENV_VALUES, f"{env!r}")
                self.assertIn("default", env, "`env` states its default")
                self.assertIsNone(env.get("default"))
                self.assertIs(env.get("required"), False, f"{env!r}")
                self.assertIsInstance(env.get("description"), str)

    def test_eda_kicad_requires_at_least_one_of_pcb_and_sch(self):
        kicad = self.eda_tables().get("kicad") or {}
        self.assertEqual(kicad.get("requires"), {"one_of": ["pcb", "sch"]},
                         f"kicad={kicad!r}")

    def test_eda_perfboard_is_an_array_of_boards_named_by_layout_perfboard(self):
        perfboard = self.eda_tables().get("perfboard") or {}
        self.assertEqual(perfboard.get("named_by"), {"layout": "perfboard"},
                         f"perfboard={perfboard!r}")
        self.assertEqual(perfboard.get("array"), "boards", f"perfboard={perfboard!r}")
        self.assertIs(perfboard.get("closed"), True, f"perfboard={perfboard!r}")
        self.assertIsInstance(perfboard.get("description"), str)
        fields = perfboard.get("fields") or {}
        self.assertEqual(list(fields), list(PERFBOARD_VALUES))
        for name, values in PERFBOARD_VALUES.items():
            with self.subTest(field=name):
                desc = fields.get(name) or {}
                self.assertEqual(desc.get("values"), values)
                self.assertIn("default", desc, f"`{name}` states its default")
                self.assertIsNone(desc.get("default"))
                # A board needs its document and its results; the height
                # limit and the netlist are optional.
                self.assertIs(desc.get("required"), name not in OPTIONAL_BOARD_FIELDS)
                self.assertIsInstance(desc.get("description"), str)

    def test_the_description_states_how_an_array_of_tables_is_written(self):
        description = str(self.schema.get("description", ""))
        self.assertIn("[[", description,
                      "the description does not say an array of tables is written [[...]]")

    def test_eda_traits_is_a_closed_capability_map_naming_skidl_for_netlist(self):
        traits = self.eda_tables().get("traits") or {}
        self.assertIs(traits.get("closed"), True, f"traits={traits!r}")
        capabilities = traits.get("map")
        self.assertIsInstance(capabilities, dict, f"traits states no map; {traits!r}")
        capabilities = capabilities or {}
        self.assertEqual(capabilities.get("netlist"), ["skidl"])
        self.assertLessEqual(set(capabilities), EDA_CAPABILITIES,
                             f"the map lists a capability the client does not honour; "
                             f"{capabilities!r}")
        self.assertNotIn("fields", traits)
        self.assertIsInstance(traits.get("description"), str)

    def test_eda_skidl_is_named_by_netlist_skidl_and_holds_its_scripts(self):
        skidl = self.eda_tables().get("skidl") or {}
        self.assertEqual(skidl.get("named_by"), {"netlist": "skidl"}, f"skidl={skidl!r}")
        self.assertIs(skidl.get("closed"), True, f"skidl={skidl!r}")
        fields = skidl.get("fields") or {}
        self.assertEqual(set(fields), {"scripts", "env", "netlists"})
        scripts = fields.get("scripts") or {}
        self.assertEqual(scripts.get("values"), EDA_SKIDL_SCRIPTS_VALUES)
        self.assertIn("default", scripts, "`scripts` states its default")
        self.assertIsNone(scripts.get("default"))
        self.assertIs(scripts.get("required"), True)
        self.assertIsInstance(scripts.get("description"), str)
        # `netlists` names the `.net` files the scripts write; a project may
        # leave it out, so it is not required and defaults to null.
        netlists = fields.get("netlists") or {}
        self.assertEqual(netlists.get("values"), EDA_SKIDL_NETLISTS_VALUES, f"{netlists!r}")
        self.assertIn("default", netlists, "`netlists` states its default")
        self.assertIsNone(netlists.get("default"))
        self.assertIs(netlists.get("required"), False, f"{netlists!r}")
        self.assertIsInstance(netlists.get("description"), str)
        self.assertIsInstance(skidl.get("description"), str)

    def test_eda_erc_is_retired_naming_skidl_scripts_and_the_netlist_trait(self):
        table = self.stacks["eda"]["stack_table"]
        self.assertNotIn("erc", table["fields"])
        erc = (table.get("retired") or {}).get("erc") or {}
        self.assertEqual(
            {k: erc.get(k) for k in ("table", "field", "trait")},
            {"table": "skidl", "field": "scripts", "trait": {"netlist": "skidl"}},
            f"retired={table.get('retired')!r}")
        self.assertIsInstance(erc.get("description"), str)

    def test_rust_arduino_and_maven_have_no_stack_table(self):
        for stack in ("rust", "arduino", "maven"):
            with self.subTest(stack=stack):
                self.assertIsNone(self.stacks[stack].get("stack_table"))


class TheShapeAndParseRulesAreStatedTest(_SchemaCase):

    def test_a_targets_that_is_not_a_table_is_undeclared_for_every_stack(self):
        for stack in ("bun", "rust", "arduino", "maven"):
            with self.subTest(stack=stack):
                self.assertEqual(self.entry(stack)["shape"]["targets_not_a_table"], "undeclared")
        with self.subTest(stack="eda"):
            self.assertIn("eda", sorted(self.stacks))
            self.assertEqual(self.entry("eda")["shape"]["targets_not_a_table"], "undeclared")

    def test_eda_skips_an_entry_that_is_not_a_table_and_refuses_an_unparseable_file(self):
        self.assertIn("eda", sorted(self.stacks))
        self.assertEqual(self.entry("eda")["shape"], {"targets_not_a_table": "undeclared",
                                                      "entry_not_a_table": "skipped",
                                                      "file_does_not_parse": "refused"})

    def test_an_entry_that_is_not_a_table_is_refused(self):
        for stack in ("bun", "rust", "arduino", "maven"):
            with self.subTest(stack=stack):
                self.assertEqual(self.entry(stack)["shape"]["entry_not_a_table"], "refused")

    def test_a_crucible_toml_that_does_not_parse(self):
        for stack in ("rust", "arduino", "maven"):
            with self.subTest(stack=stack):
                self.assertEqual(self.entry(stack)["shape"]["file_does_not_parse"], "refused")
        for stack in ("bun", "python", "go"):
            with self.subTest(stack=stack):
                self.assertEqual(
                    self.stacks[stack]["stack_table"]["shape"]["file_does_not_parse"],
                    "undeclared")


class TheReservedFrameworksAndTheSkipRuleAreStatedTest(_SchemaCase):

    def test_the_reserved_frameworks_per_stack(self):
        reserved = self.schema["reserved_frameworks"]
        self.assertEqual(set(reserved), set(RESERVED))
        for owner, frameworks in RESERVED.items():
            with self.subTest(owner=owner):
                self.assertEqual(sorted(reserved[owner]), sorted(frameworks))

    def test_eda_reserves_eda_pytest_eda_gate_and_eda_perfboard(self):
        self.assertEqual(self.schema["reserved_frameworks"].get("eda"), EDA_FRAMEWORKS)

    def test_each_targets_stacks_framework_values_and_retired_values_are_its_reserved(self):
        reserved = self.schema["reserved_frameworks"]
        for stack in ("bun", "rust", "arduino", "maven", "eda"):
            with self.subTest(stack=stack):
                self.assertIn(stack, sorted(self.stacks))
                framework = self.field(stack, "framework")
                self.assertEqual(sorted([*framework["values"], *(framework.get("retired") or {})]),
                                 sorted(reserved[stack]))
        self.assertEqual(sorted(self.field("eda", "framework").get("retired") or {}),
                         [RETIRED_PERFBOARD])

    def test_the_targets_readers_skip_and_bun_refuses_another_stacks_framework(self):
        skip = self.schema["skip_rule"]
        self.assertEqual(sorted(skip["readers"]), ["arduino", "eda", "maven", "rust"])
        self.assertEqual(skip["decided_on"], "framework")
        self.assertIn("namespace", skip["description"].lower())
        self.assertIn("eda", skip["description"])
        for stack in ("rust", "arduino", "maven", "eda"):
            with self.subTest(stack=stack):
                self.assertIn(stack, sorted(self.stacks))
                self.assertEqual(self.entry(stack)["other_stacks"], "skipped")
        self.assertEqual(self.entry("bun")["other_stacks"], "refused")


class TheWriterRuleIsWrittenDownTest(_SchemaCase):

    def setUp(self):
        super().setUp()
        self.writer = self.schema["writer"]

    def test_a_writer_writes_the_stacks_and_fields_it_knows_and_always_framework(self):
        self.assertEqual(self.writer["writes"], "known")
        self.assertEqual(self.writer["always_writes"], ["framework"])

    def test_a_newer_version_warns_naming_it_and_never_blocks(self):
        newer = self.writer["newer_version"]
        self.assertEqual(newer, {"writes": "known", "warn": True,
                                 "names_version": True, "blocked": False})

    def test_a_writer_never_removes_a_field_it_does_not_know(self):
        self.assertEqual(self.writer["unknown_field"], "keep")

    def test_with_no_schema_a_writer_writes_nothing_it_cannot_check_and_warns(self):
        self.assertEqual(self.writer["no_schema"], {"writes": "nothing-unchecked",
                                                    "warn": True, "blocked": False})
        self.assertIn("declaration_schema", self.writer["description"])


if __name__ == "__main__":
    unittest.main()
