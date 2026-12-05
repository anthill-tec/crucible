"""An eda project maps `sim = "ngspice"` in `[eda.traits]` and names its
ngspice decks, and each deck's measurement bounds, in `[[eda.ngspice.decks]]`;
eda's reader reads each deck as an `integration` entry or refuses what it
does not honour.

- Read: `sim = "ngspice"` with one deck bounding two measurements is one
  `integration/sim/<deck stem>` entry of framework `eda-ngspice` (tier
  `integration`, label `sim/<stem>`), the deck relative or absolute; a deck
  with no `meas`, or an empty one, is read; a bound with only `min`, only
  `max`, negative values, integers, an exponent, and `min` = `max` is read; a
  lone mixed-case name is read; two decks are two entries; decks sit beside
  the other traits and the `[targets]` entries; `[eda.ngspice] env` is read
  as `(name, value)` pairs in declared order through the tool tables' `env`
  validator.
- Refused, one case each, naming the file and what it refuses: the trait
  with no table and the table with no trait; no deck, an empty table and
  `decks = []`; an unknown key in `[eda.ngspice]`, in a deck and in a bound;
  a deck with no `deck`, one that is missing, a directory, or not `.cir`; a
  bound that is not a table, with neither side, with a boolean, NaN or an
  infinity, and with `min` > `max`; a measurement named `runs` or `RUNS`, one
  holding a space, a tab or `=`, and two names equal once lowercased; two
  decks sharing a stem; a deck key equal to a `[targets]` key; a protected
  `env` name, a name off the pattern and a value that is not a string.
- Every refusal that lists the vocabulary names `sim (ngspice)` after
  `drc (kicad)`.

Every refusal is the shared `DeclarationRefused`, raised at the declaration
read -- before a verb could post anything.

The seam is eda's own `_read_declaration`, loaded by file path and driven
in-process over a temporary project dir holding the schema harness's path
fixture (which lays down a `.cir` deck). No process is spawned and no board
is touched.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_an_eda_ngspice_deck_declares_its_bounds
"""

import json
import os
import re
import unittest
from pathlib import Path

from tests.client.declaration_schema_harness import (
    FIXTURE_CIR,
    FIXTURE_DIR,
    FIXTURE_FILE,
    FIXTURE_KICAD_PCB,
    FIXTURE_PERF,
    FIXTURE_RESULTS,
    client,
    declaration_refused,
    new_project,
    write_path_fixture,
    write_toml,
)

SIM_NGSPICE = '[eda.traits]\nsim = "ngspice"\n'
SIM_TRAIT = 'sim = "ngspice"'
NGSPICE_TABLE = "[eda.ngspice]"
DECKS = "[[eda.ngspice.decks]]"
#: The entry the path fixture's `sim/rc.cir` declares, and its framework.
DECK_KEY = "integration/sim/rc"
FRAMEWORK = "eda-ngspice"
#: Each capability a refusal that lists the vocabulary names, `sim (ngspice)`
#: among them.
CAPABILITIES = ("netlist (skidl)", "layout (perfboard)", "drc (kicad)", "sim (ngspice)")
#: How the reader refuses a key a closed table does not list.
UNLISTED_KEY_WORDS = re.compile(r"is not a key .* accepts")


def deck(path=FIXTURE_CIR, meas=None, **extra):
    """One `[[eda.ngspice.decks]]` table naming `path`; each of `extra` is
    added as `name = <TOML value>`; `meas`, when not None, is the body of the
    deck's `[eda.ngspice.decks.meas]` sub-table (an empty body declares it
    empty)."""
    lines = [DECKS, f"deck = {json.dumps(path)}"]
    lines += [f"{name} = {value}" for name, value in extra.items()]
    if meas is not None:
        lines += ["", "[eda.ngspice.decks.meas]", meas]
    return "\n".join(lines) + "\n\n"


def sim(*decks, table=""):
    """`sim = "ngspice"`, an `[eda.ngspice]` holding `table` when given, then
    each of `decks` (one `sim/rc.cir` deck when none is given)."""
    head = f"{NGSPICE_TABLE}\n{table}\n\n" if table else ""
    return f"{SIM_NGSPICE}\n{head}{''.join(decks or (deck(),))}"


class _NgspiceDeclarationRead(unittest.TestCase):
    """A temporary project holding the path fixture, read by eda's reader."""

    def setUp(self):
        self.eda = client("eda")
        self.project = new_project(self)
        write_path_fixture(self.project)
        self.toml_path = os.path.join(self.project, "crucible.toml")

    def at(self, rel):
        return os.path.join(self.project, rel)

    def lay_deck(self, rel):
        """A further deck file at `rel` in the project; answers `rel`."""
        target = Path(self.project, rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("* deck\n.end\n", encoding="utf-8")
        return rel

    def read(self, text):
        write_toml(self.project, text)
        return self.eda._read_declaration(self.project)

    def accepted(self, text):
        try:
            return self.read(text)
        except declaration_refused("eda") as refusal:
            raise self.failureException(f"eda refuses {text!r}: {refusal}") from refusal

    def entries(self, text):
        """`[(key, tier, label, framework)]` of every entry eda reads from
        `text`, in key order."""
        return tuple((e.key, e.tier, e.label, e.framework) for e in self.accepted(text).entries)

    def refused(self, text):
        """eda's refusal of `text`: `(its detail, its detail and help)`, each
        with backticks dropped and the file's path cut out (so a word under
        test is never found in the path). The refusal names the file."""
        with self.assertRaises(declaration_refused("eda"),
                               msg=f"eda accepts {text!r}") as caught:
            self.read(text)
        refusal = caught.exception
        detail = str(refusal).replace("`", "")
        self.assertIn(self.toml_path, detail, f"the refusal names the file; {detail!r}")
        words = " ".join([str(refusal), *map(str, getattr(refusal, "help", []))])
        return (detail.replace(self.toml_path, "<file>"),
                words.replace("`", "").replace(self.toml_path, "<file>"))

    def assert_names_word(self, word, text):
        """`text` names `word` as a whole word (`decks` never counts as
        naming `deck`, nor `vmax` as naming `max`)."""
        self.assertRegex(text, rf"\b{re.escape(word)}\b",
                         f"the refusal names {word!r}; {text!r}")

    def assert_names_name(self, name, detail):
        """`detail` names the measurement `name`, as written or escaped."""
        self.assertTrue(name in detail or repr(name)[1:-1] in detail,
                        f"the refusal names {name!r}; {detail!r}")


class SimNgspiceIsReadTest(_NgspiceDeclarationRead):
    """`sim = "ngspice"` beside its decks: each deck is read as one
    `integration/sim/<deck stem>` entry of framework `eda-ngspice`."""

    ONE = ((DECK_KEY, "integration", "sim/rc", FRAMEWORK),)

    def test_one_deck_bounding_two_measurements_is_one_integration_sim_entry(self):
        declared = self.accepted(sim(deck(meas="vmax = { min = 3.5, max = 3.8 }\n"
                                                "trise = { max = 2.5e-3 }")))
        self.assertEqual(tuple((e.key, e.tier, e.label, e.framework) for e in declared.entries),
                         self.ONE)
        self.assertIsNone(declared.python, "a deck declares no interpreter")
        self.assertEqual(tuple(declared.ngspice_env), (), "no env is declared")

    def test_an_absolute_deck_inside_the_project_is_read(self):
        self.assertEqual(self.entries(sim(deck(self.at(FIXTURE_CIR)))), self.ONE)

    def test_a_deck_with_no_meas_is_read(self):
        self.assertEqual(self.entries(sim(deck())), self.ONE)

    def test_a_deck_with_an_empty_meas_is_read(self):
        inline = f'{DECKS}\ndeck = "{FIXTURE_CIR}"\nmeas = {{}}\n\n'
        for text in (sim(deck(meas="")), sim(inline)):
            with self.subTest(text=text):
                self.assertEqual(self.entries(text), self.ONE)

    def test_each_bound_form_the_spec_allows_is_read(self):
        bounds = {
            "only min": "vout = { min = 3.5 }",
            "only max": "vout = { max = 3.8 }",
            "negative values": "vout = { min = -5.5, max = -0.25 }",
            "integers": "vout = { min = -5, max = 5 }",
            "an exponent": "trise = { max = 2.5e-3 }",
            "zero": "vout = { min = 0, max = 0.0 }",
            "min equal to max": "vout = { min = 4.96629, max = 4.96629 }",
            "a lone mixed-case name": "VMax = { min = 4.9 }",
        }
        for why, meas in bounds.items():
            with self.subTest(bound=why):
                self.assertEqual(self.entries(sim(deck(meas=meas))), self.ONE)

    def test_two_decks_are_two_entries_each_keyed_by_its_own_stem(self):
        second = self.lay_deck("sim/filter.cir")
        self.assertEqual(self.entries(sim(deck(), deck(second))),
                         (("integration/sim/filter", "integration", "sim/filter", FRAMEWORK),
                          (DECK_KEY, "integration", "sim/rc", FRAMEWORK)))

    def test_a_deck_beside_every_other_trait_and_a_targets_entry_is_read(self):
        text = (f'[targets."unit"]\nframework = "eda-pytest"\npaths = ["{FIXTURE_DIR}"]\n\n'
                '[eda.traits]\nnetlist = "skidl"\nlayout = "perfboard"\ndrc = "kicad"\n'
                'sim = "ngspice"\n\n'
                f'[eda.skidl]\nscripts = ["{FIXTURE_FILE}"]\n\n'
                f'[eda.kicad]\npcb = ["{FIXTURE_KICAD_PCB}"]\n\n'
                f'[[eda.perfboard.boards]]\ndocument = "{FIXTURE_PERF}"\n'
                f'results = "{FIXTURE_RESULTS}"\n\n'
                + deck(meas="vmax = { max = 5 }"))
        self.assertEqual(
            [(key, framework) for key, _tier, _label, framework in self.entries(text)],
            [(DECK_KEY, FRAMEWORK), ("module/layout/led_board", "eda-perfboard"),
             ("unit", "eda-pytest")])

    def test_env_is_read_as_declared_pairs_in_declared_order(self):
        text = sim(table='env = { SPICE_LIB_DIR = "lib", NGSPICE_INPUT_DIR = "~/decks", '
                         'SPICE_SCRIPTS = "$HOME/s", _EMPTY = "" }')
        declared = self.accepted(text)
        self.assertEqual(tuple(declared.ngspice_env),
                         (("SPICE_LIB_DIR", "lib"), ("NGSPICE_INPUT_DIR", "~/decks"),
                          ("SPICE_SCRIPTS", "$HOME/s"), ("_EMPTY", "")))
        self.assertEqual(tuple(declared.skidl_env), (), "ngspice's env is its own")
        self.assertEqual(tuple(declared.kicad_env), (), "ngspice's env is its own")

    def test_an_empty_env_is_read_as_no_pairs(self):
        self.assertEqual(tuple(self.accepted(sim(table="env = {}")).ngspice_env), ())


class SimAndItsDecksAgreeTest(_NgspiceDeclarationRead):
    """`sim = "ngspice"` needs at least one deck; a deck needs the trait."""

    def test_sim_ngspice_with_no_ngspice_table_is_refused_naming_the_decks(self):
        detail, words = self.refused(SIM_NGSPICE)
        self.assertIn(DECKS, words)

    def test_sim_ngspice_with_an_empty_ngspice_table_is_refused_naming_the_decks(self):
        _detail, words = self.refused(f"{SIM_NGSPICE}\n{NGSPICE_TABLE}\n")
        self.assertIn(DECKS, words)

    def test_sim_ngspice_with_an_empty_decks_list_is_refused_naming_the_decks(self):
        _detail, words = self.refused(f"{SIM_NGSPICE}\n{NGSPICE_TABLE}\ndecks = []\n")
        self.assertIn(DECKS, words)

    def test_sim_ngspice_with_only_env_is_refused_naming_the_decks(self):
        _detail, words = self.refused(
            f'{SIM_NGSPICE}\n{NGSPICE_TABLE}\nenv = {{ SPICE_LIB_DIR = "lib" }}\n')
        self.assertIn(DECKS, words)

    def test_a_deck_with_no_sim_trait_is_refused_naming_the_trait_to_add(self):
        for text in (deck(), f"[eda.traits]\n\n{deck()}",
                     f'[eda.traits]\nnetlist = "skidl"\n\n[eda.skidl]\n'
                     f'scripts = ["{FIXTURE_FILE}"]\n\n{deck()}'):
            with self.subTest(text=text):
                detail, words = self.refused(text)
                self.assertIn("eda.ngspice", detail)
                self.assertIn("[eda.traits]", words)
                self.assertIn(SIM_TRAIT, words)


class TheNgspiceTablesAreClosedTest(_NgspiceDeclarationRead):
    """`[eda.ngspice]` holds only `decks` and `env`, a deck only `deck` and
    `meas`, a bound only `min` and `max`: any other key is refused naming it
    and what the table accepts."""

    def test_an_unknown_key_in_the_ngspice_table_is_refused_naming_decks_and_env(self):
        detail, words = self.refused(sim(table="foo = 1"))
        self.assertIn(f"{NGSPICE_TABLE} foo", detail)
        rest = words.replace(f"{NGSPICE_TABLE} foo", "").replace(DECKS, "")
        self.assert_names_word("decks", rest)
        self.assert_names_word("env", rest)

    def test_an_unknown_key_in_a_deck_is_refused_naming_deck_and_meas(self):
        detail, words = self.refused(sim(deck(tier='"module"')))
        self.assertIn("eda.ngspice.decks", detail)
        self.assertIn("tier", detail)
        rest = words.replace(DECKS, "").replace(FIXTURE_CIR, "").replace("eda.ngspice.decks", "")
        self.assert_names_word("deck", rest)
        self.assert_names_word("meas", rest)

    def test_an_unknown_key_in_a_bound_is_refused_naming_min_and_max(self):
        detail, words = self.refused(sim(deck(meas="vout = { min = 1, typ = 2 }")))
        self.assertIn("eda.ngspice.decks", detail)
        self.assertIn("typ", detail)
        self.assertIn("vout", detail)
        self.assert_names_word("min", words)
        self.assert_names_word("max", words)


class ADeckFileIsAnExistingCirFileTest(_NgspiceDeclarationRead):
    """`deck` is required and names an existing `.cir` file: a deck with no
    `deck`, a missing file, a directory, another suffix and a non-string are
    each refused naming `[[eda.ngspice.decks]] deck`."""

    def assert_deck_refused(self, value):
        detail, _words = self.refused(sim(f"{DECKS}\ndeck = {value}\n\n"))
        self.assertIn(f"{DECKS} deck", detail)
        return detail

    def test_a_deck_with_no_deck_field_is_refused_naming_deck(self):
        detail, _words = self.refused(sim(f"{DECKS}\n\n[eda.ngspice.decks.meas]\n"
                                          "vmax = { max = 5 }\n\n"))
        self.assertIn("eda.ngspice.decks", detail)
        self.assert_names_word("deck", detail.replace("eda.ngspice.decks", ""))

    def test_a_missing_deck_is_refused_naming_it(self):
        detail = self.assert_deck_refused('"sim/absent.cir"')
        self.assertIn("sim/absent.cir", detail)

    def test_a_missing_absolute_deck_is_refused(self):
        self.assert_deck_refused(json.dumps(self.at("sim/absent.cir")))

    def test_a_directory_is_refused_as_a_deck(self):
        self.assertTrue(os.path.isdir(self.at("sim")))
        self.assert_deck_refused('"sim"')

    def test_a_deck_that_is_not_a_cir_file_is_refused(self):
        spice = self.lay_deck("sim/rc.sp")
        for value in (spice, FIXTURE_FILE, FIXTURE_PERF):
            with self.subTest(deck=value):
                self.assert_deck_refused(json.dumps(value))

    def test_a_deck_that_is_not_a_string_is_refused(self):
        for value in ("7", '""', f'["{FIXTURE_CIR}"]'):
            with self.subTest(deck=value):
                self.assert_deck_refused(value)


class ABoundIsAFiniteRangeTest(_NgspiceDeclarationRead):
    """A bound holds at least one of `min` and `max`, each a finite number
    (never a boolean, NaN or an infinity), `min` at most `max`; anything else
    is refused naming the measurement and what is wrong with its bound."""

    def assert_bound_refused(self, meas, *named):
        detail, words = self.refused(sim(deck(meas=meas)))
        self.assertIn("eda.ngspice.decks", detail)
        self.assertIn("vout", detail, "the refusal names the measurement")
        for word in named:
            self.assert_names_word(word, detail)
        return detail, words

    def test_a_bound_that_is_not_a_table_is_refused(self):
        self.assert_bound_refused("vout = 3.5")

    def test_a_bound_with_neither_side_is_refused_naming_min_and_max(self):
        _detail, words = self.assert_bound_refused("vout = {}")
        self.assert_names_word("min", words)
        self.assert_names_word("max", words)

    def test_a_boolean_side_is_refused_naming_it(self):
        self.assert_bound_refused("vout = { min = true }", "min")
        self.assert_bound_refused("vout = { max = false }", "max")

    def test_a_nan_side_is_refused_naming_it(self):
        self.assert_bound_refused("vout = { max = nan }", "max")

    def test_an_infinite_side_is_refused_naming_it(self):
        self.assert_bound_refused("vout = { min = inf }", "min")
        self.assert_bound_refused("vout = { max = -inf }", "max")

    def test_a_string_side_is_refused_naming_it(self):
        self.assert_bound_refused('vout = { min = "3.5" }', "min")

    def test_min_above_max_is_refused_naming_both(self):
        self.assert_bound_refused("vout = { min = 3.8, max = 3.5 }", "min", "max")


class AMeasurementNameIsOneNgspiceCanPrintTest(_NgspiceDeclarationRead):
    """A measurement name is refused when it is `runs` in any case, holds
    whitespace or `=`, or equals another name of the same deck once both are
    lowercased; each refusal names the measurement."""

    def assert_name_refused(self, meas, *names):
        detail, _words = self.refused(sim(deck(meas=meas)))
        self.assertIn("eda.ngspice.decks", detail)
        for name in names:
            self.assert_names_name(name, detail)

    def test_a_measurement_named_runs_is_refused(self):
        self.assert_name_refused("runs = { max = 1 }", "runs")

    def test_a_measurement_named_runs_in_upper_case_is_refused(self):
        self.assert_name_refused("RUNS = { max = 1 }", "RUNS")

    def test_a_measurement_name_holding_a_space_is_refused(self):
        self.assert_name_refused('"v out" = { max = 1 }', "v out")

    def test_a_measurement_name_holding_a_tab_is_refused(self):
        self.assert_name_refused('"v\\tout" = { max = 1 }', "v\tout")

    def test_a_measurement_name_holding_an_equals_sign_is_refused(self):
        self.assert_name_refused('"v=out" = { max = 1 }', "v=out")

    def test_two_names_equal_once_lowercased_are_refused_naming_both(self):
        self.assert_name_refused("vmax = { max = 5 }\nVMax = { min = 1 }", "vmax", "VMax")

    def test_the_same_name_in_two_decks_is_not_a_collision(self):
        second = self.lay_deck("sim/filter.cir")
        text = sim(deck(meas="vmax = { max = 5 }"), deck(second, meas="VMax = { max = 5 }"))
        self.assertEqual(len(self.accepted(text).entries), 2)


class TwoDecksMayNotCollideTest(_NgspiceDeclarationRead):
    """Two decks whose files share a stem would declare one key, and a deck
    whose key equals a `[targets]` key would shadow it: each is refused
    naming both."""

    def test_two_decks_sharing_a_stem_are_refused_naming_both(self):
        first = self.lay_deck("sim/top/rc.cir")
        second = self.lay_deck("sim/bottom/rc.cir")
        detail, words = self.refused(sim(deck(first), deck(second)))
        self.assertIn(DECKS, words)
        self.assertIn(first, detail)
        self.assertIn(second, detail)

    def test_a_deck_key_equal_to_a_targets_key_is_refused_naming_both(self):
        text = (f'[targets."{DECK_KEY}"]\nframework = "eda-pytest"\n'
                f'paths = ["{FIXTURE_DIR}"]\n\n' + sim())
        detail, words = self.refused(text)
        self.assertIn(DECK_KEY, detail)
        self.assertIn("[targets.", words)
        self.assertIn(DECKS, words)
        self.assertIn(FIXTURE_CIR, words)


class TheNgspiceEnvIsValidatedAsEveryToolTablesEnvTest(_NgspiceDeclarationRead):
    """`[eda.ngspice] env` goes through the tool tables' `env` validator: a
    protected name, a name off the pattern and a value that is not a string
    are each refused naming `[eda.ngspice] env`, for its own fault."""

    def assert_env_refused(self, env, name=None):
        detail, _words = self.refused(sim(table=f"env = {env}"))
        self.assertIn(f"{NGSPICE_TABLE} env", detail)
        self.assertNotRegex(detail, UNLISTED_KEY_WORDS,
                            "env is a key [eda.ngspice] accepts: the refusal is for its value")
        if name:
            self.assertIn(name, detail)

    def test_a_protected_name_is_refused_naming_it(self):
        for name in ("PATH", "HOME", "LD_PRELOAD", "CRUCIBLE_URL"):
            with self.subTest(name=name):
                self.assert_env_refused(f'{{ {name} = "/x" }}', name)

    def test_a_name_off_the_pattern_is_refused(self):
        self.assert_env_refused('{ "8SPICE" = "lib" }', "8SPICE")

    def test_a_value_that_is_not_a_string_is_refused(self):
        self.assert_env_refused("{ SPICE_LIB_DIR = 8 }", "SPICE_LIB_DIR")

    def test_an_env_that_is_not_a_table_is_refused(self):
        self.assert_env_refused('"SPICE_LIB_DIR=lib"')


class TheVocabularyNamesEveryCapabilityTest(_NgspiceDeclarationRead):
    """Every refusal that lists the vocabulary names each capability an
    operator can declare, `sim (ngspice)` included, in whatever order."""

    def test_each_refusal_listing_the_vocabulary_names_every_capability(self):
        for traits in ('thermal = "elmer"', 'sim = "kicad"', 'sim = "spice"', "sim = 7",
                       'drc = "ngspice"', 'netlist = "ngspice"'):
            for capability in CAPABILITIES:
                with self.subTest(traits=traits, capability=capability):
                    _detail, words = self.refused(f"[eda.traits]\n{traits}\n")
                    self.assertIn(capability, words)


if __name__ == "__main__":
    unittest.main()
