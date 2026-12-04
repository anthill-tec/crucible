"""The declaration schema (`clients/crucible-declaration.schema.json`)
documents a python project's suites, and the python client agrees with it.

A python suite is a `[targets."<tier>"]` or `[targets."<tier>/<label>"]` entry
whose `framework` is one of python's runners (`unittest`, `pytest`), with a
required `start_dir` and an optional `pattern`. The schema states it as
python's `entry`, in the descriptor vocabulary the other `[targets]` stacks'
entries use (see `tests/client/declaration_schema_harness.py`); python, like
every `[targets]` reader, skips an entry naming another stack's framework.

The agreement half drives the python client's own declaration -- the suites
its gate composes, read through the shared core -- with entries, keys and
file shapes generated from the schema, and checks that the client does what
the schema says: an entry the schema accepts is a suite under its key, one it
refuses is refused, one it skips is no suite. Every verdict is computed from
the schema, never assumed.

Invocation:
    .venv/bin/python clients/python-crucible.py unit \
        --start-dir tests/client/unit \
        --pattern 'test_the_declaration_schema_documents_pythons_suites.py'
"""

import os
import unittest
from types import SimpleNamespace
from unittest import mock

from tests.client.declaration_schema_harness import (
    ACCEPTED,
    REFUSED,
    SKIPPED,
    UNDECLARED,
    candidate_entries,
    client,
    complete_entries,
    declaration_refused,
    load_schema,
    new_project,
    retired_frameworks,
    sample_keys,
    sample_values,
    schema_verdict,
    write_path_fixture,
    write_targets_entries,
    write_targets_toml,
    write_toml,
    wrong_keys,
)

STACK = "python"
#: The key python's own entry is written under, and the key another stack's
#: entry sits under beside it.
OWN_KEY = "unit"
BESIDE_KEY = "integration/beside"
#: A crucible.toml that does not parse.
UNPARSEABLE = "[targets.unit\nframework = unittest\n"

#: What the python client answers for an entry the schema says it skips, or
#: a shape the schema says declares nothing: no suite under the key.
_OUTCOME = {ACCEPTED: ACCEPTED, REFUSED: REFUSED, SKIPPED: UNDECLARED,
            "undeclared": UNDECLARED, "refused": REFUSED, "skipped": UNDECLARED}

_CLIENT_ENV = ("PY_CRUCIBLE_PYTHON", "PYTHON_CRUCIBLE_PROJECT_DIR")


def python_verdict(project_dir, key):
    """What the python client makes of the project's crucible.toml for `key`:
    ACCEPTED when the suites its gate composes hold one under `key`,
    UNDECLARED when they hold none (skipped or absent), REFUSED when the
    declaration is refused."""
    module = client(STACK)
    args = SimpleNamespace(project_dir=project_dir, suites=None, runner=None,
                           python=None, start_dir=None, pattern=None, agent=None)
    try:
        suites = module._axi().declared_gate_suites(
            args, module._TIER_DECLARATION_SURFACE, STACK)
    except declaration_refused(STACK):
        return REFUSED
    return ACCEPTED if any(suite.target == key for suite in suites) else UNDECLARED


def _short(value, limit=120):
    text = repr(value)
    return text if len(text) <= limit else text[:limit] + "..."


class _PythonEntryCase(unittest.TestCase):

    def setUp(self):
        self.schema = load_schema(self)
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        for name in _CLIENT_ENV:
            os.environ.pop(name, None)

    def entry_desc(self):
        stacks = self.schema.get("stacks") or {}
        self.assertIn(STACK, sorted(stacks), "the schema names no python stack")
        entry = (stacks.get(STACK) or {}).get("entry")
        self.assertIsInstance(entry, dict,
                              f"the schema states python's [targets] entry; "
                              f"python={stacks.get(STACK)!r}")
        return entry if isinstance(entry, dict) else {"fields": {}, "key": {}}

    def field(self, name):
        fields = self.entry_desc().get("fields") or {}
        self.assertIn(name, sorted(fields), f"python's entry states `{name}`")
        return fields.get(name) or {}


# ── what the schema says ───────────────────────────────────────────────────

class TheSchemaDocumentsPythonsSuiteEntryTest(_PythonEntryCase):

    def test_pythons_description_names_its_targets_entries(self):
        description = (self.schema.get("stacks") or {}).get(STACK, {}).get("description")
        self.assertIsInstance(description, str)
        self.assertIn("[targets", str(description),
                      "python's description says where its suites are declared")
        self.assertNotIn("reads no [targets]", str(description))

    def test_the_framework_is_required_and_is_one_of_pythons_own_runners(self):
        framework = self.field("framework")
        self.assertIs(framework.get("required"), True,
                      "the framework is what makes an entry python's")
        self.assertEqual(sorted(framework.get("values") or []),
                         sorted(self.schema["reserved_frameworks"][STACK]),
                         "an entry names one of the runners python reserves")
        self.assertEqual(sorted(framework.get("values") or []),
                         ["pytest", "unittest"])

    def test_start_dir_is_required_and_described(self):
        start_dir = self.field("start_dir")
        self.assertIs(start_dir.get("required"), True)
        self.assertTrue(str(start_dir.get("description") or "").strip(),
                        f"start_dir={start_dir!r}")

    def test_pattern_is_optional_and_described(self):
        pattern = self.field("pattern")
        self.assertIs(pattern.get("required"), False)
        self.assertTrue(str(pattern.get("description") or "").strip(),
                        f"pattern={pattern!r}")

    def test_an_entrys_key_is_a_tier_with_an_optional_label_as_edas_is(self):
        key = self.entry_desc().get("key") or {}
        eda_key = self.schema["stacks"]["eda"]["entry"]["key"]
        for part in ("form", "tiers", "label"):
            with self.subTest(part=part):
                self.assertEqual(key.get(part), eda_key.get(part),
                                 f"python's suites take the same tier "
                                 f"vocabulary; key={key!r}")

    def test_python_skips_another_stacks_entry_and_the_skip_rule_says_so(self):
        self.assertEqual(self.entry_desc().get("other_stacks"), "skipped")
        self.assertIn(STACK, self.schema["skip_rule"]["readers"],
                      "python is a [targets] reader that skips another "
                      "stack's entry")


# ── the python client agrees ───────────────────────────────────────────────

class ThePythonClientAgreesWithItsSuiteEntryTest(_PythonEntryCase):

    def verdict(self, project, entry, key=OWN_KEY):
        write_path_fixture(project)
        write_targets_toml(project, key, entry)
        return python_verdict(project, key)

    def expected(self, entry, key=None):
        return _OUTCOME[schema_verdict(self.schema, STACK, entry, key)]

    def complete(self):
        """python's complete entries, generated from the schema, once the
        schema states the entry."""
        self.entry_desc()
        return complete_entries(self.schema, STACK)

    def test_every_generated_entry_gets_the_schemas_verdict(self):
        self.entry_desc()
        project = new_project(self)
        candidates = candidate_entries(self.schema, STACK, project)
        mismatches, verdicts = [], {}
        for entry in candidates:
            expected, actual = self.expected(entry), self.verdict(project, entry)
            verdicts[actual] = verdicts.get(actual, 0) + 1
            if actual != expected:
                mismatches.append((entry, expected, actual))
        shown = "; ".join(f"{_short(e)} schema={x} client={a}"
                          for e, x, a in mismatches[:4])
        self.assertEqual(len(mismatches), 0,
                         f"{len(mismatches)} of {len(candidates)} python entries "
                         f"disagree, e.g. {shown}")
        self.assertGreater(verdicts.get(ACCEPTED, 0), 0, f"verdicts={verdicts!r}")
        self.assertGreater(verdicts.get(REFUSED, 0), 0, f"verdicts={verdicts!r}")
        self.assertLessEqual(set(verdicts), {ACCEPTED, REFUSED, UNDECLARED})

    def test_every_allowed_value_is_read_as_a_suite(self):
        project = new_project(self)
        for entry in self.complete():
            for name, fdesc in (self.entry_desc().get("fields") or {}).items():
                for value in sample_values(fdesc):
                    with self.subTest(field=name, value=value, entry=_short(entry)):
                        candidate = {**entry, name: value}
                        self.assertEqual(self.expected(candidate), ACCEPTED,
                                         f"the schema accepts {candidate!r}")
                        self.assertEqual(self.verdict(project, candidate), ACCEPTED)

    def test_every_key_the_schema_allows_is_read_and_every_other_refused(self):
        key_desc = self.entry_desc().get("key") or {}
        self.assertIn("tiers", key_desc, f"key={key_desc!r}")
        project = new_project(self)
        entry = self.complete()[0]
        for key in sample_keys(key_desc):
            with self.subTest(key=key):
                self.assertEqual(self.verdict(project, entry, key), ACCEPTED)
        for key in wrong_keys(key_desc):
            with self.subTest(key=key):
                self.assertEqual(self.verdict(project, entry, key),
                                 self.expected(entry, key))
                self.assertEqual(self.expected(entry, key), REFUSED)

    def test_python_follows_its_entrys_shape_rules(self):
        shape = self.entry_desc().get("shape") or {}
        project = new_project(self)
        own = self.complete()[0]
        cases = (("targets_not_a_table", "targets = 7\n"),
                 ("file_does_not_parse", UNPARSEABLE))
        for rule, text in cases:
            with self.subTest(rule=rule):
                self.assertIn(rule, shape, f"shape={shape!r}")
                write_toml(project, text)
                self.assertEqual(python_verdict(project, OWN_KEY),
                                 _OUTCOME.get(str(shape.get(rule))))
        with self.subTest(rule="entry_not_a_table"):
            self.assertIn("entry_not_a_table", shape, f"shape={shape!r}")
            write_path_fixture(project)
            write_targets_entries(project, {OWN_KEY: own, BESIDE_KEY: 7})
            verdict = python_verdict(project, BESIDE_KEY)
            self.assertEqual(verdict, _OUTCOME.get(str(shape.get("entry_not_a_table"))))

    def test_python_skips_every_other_stacks_complete_entry_beside_its_own(self):
        own = self.complete()[0]
        project = new_project(self)
        seen = set()
        for owner, frameworks in self.schema["reserved_frameworks"].items():
            if owner == STACK:
                continue
            owner_desc = self.schema["stacks"].get(owner, {}).get("entry")
            retired = retired_frameworks(owner_desc)
            for framework in frameworks:
                if owner_desc is not None and framework not in retired:
                    entries = complete_entries(self.schema, owner, framework)
                else:
                    entries = [{"framework": framework}]
                for entry in entries:
                    with self.subTest(owner=owner, entry=_short(entry)):
                        self.assertEqual(schema_verdict(self.schema, STACK, entry),
                                         SKIPPED)
                        write_path_fixture(project)
                        write_targets_entries(project, {OWN_KEY: own,
                                                        BESIDE_KEY: entry})
                        self.assertEqual(python_verdict(project, BESIDE_KEY),
                                         UNDECLARED, "another stack's entry is "
                                                     "no python suite")
                        self.assertEqual(python_verdict(project, OWN_KEY), ACCEPTED,
                                         "and it does not stop python reading "
                                         "its own")
                seen.add(framework)
        self.assertIn("eda-pytest", seen)

    def test_an_entry_naming_a_framework_no_stack_reserves_is_refused(self):
        project = new_project(self)
        entry = {**self.complete()[0], "framework": "trial"}
        self.assertEqual(self.expected(entry), REFUSED)
        self.assertEqual(self.verdict(project, entry), REFUSED)

    def test_an_entry_with_no_start_dir_is_refused(self):
        project = new_project(self)
        entry = {k: v for k, v in self.complete()[0].items() if k != "start_dir"}
        self.assertEqual(self.expected(entry), REFUSED)
        self.assertEqual(self.verdict(project, entry), REFUSED)


if __name__ == "__main__":
    unittest.main()
