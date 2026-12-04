"""The declaration schema (`clients/crucible-declaration.schema.json`)
documents the `[gate.scope]` table every client reads, and every client
agrees with it.

The table is not one stack's: every client reads it through the shared core.
The schema states it under a top-level `tables` map, keyed by how
crucible.toml writes it (`gate.scope`), in the descriptor vocabulary the
stacks' own tables use (see `tests/client/declaration_schema_harness.py`):

    location   {"file": "crucible.toml", "table": "gate.scope"}
    closed     true: an unlisted key is refused
    shape      {"table_not_a_table": "refused", "file_does_not_parse": "undeclared"}
    fields     suites  a mapping of suite names to lists of non-blank globs,
                       default {}
               full    a list of non-blank globs, default []
               ignore  a list of non-blank globs, default [], in the same
                       form as `full`
               base    a non-blank git ref, default "develop"

A list of globs is `{"list": {"min": 0, "items": {"pattern": ["<NAME>"]}}}`;
`suites` is `{"mapping": {"names": <regex>, "values": <that list form>}}`.

The AGREEMENT tests generate tables from the schema -- each field at every value it allows and at values it
refuses, an unlisted key, a scope that is not a table, a file that does not
parse -- and drive every client's `resolve_gate_scope_declaration()` with
each: a table the schema allows is read (each field it leaves out at its
default), and one it refuses is refused with `DeclarationRefused`.
"""

import re
import unittest

from tests.client.declaration_schema_harness import (
    ACCEPTED,
    REFUSED,
    STACKS,
    UNDECLARED,
    UNLISTED_FIELD,
    UNPARSEABLE_TOML,
    WRONG_VALUE,
    client,
    load_schema,
    new_project,
    toml_key,
    toml_value,
    values_ok,
    values_samples,
    values_wrong,
    write_toml,
)

TABLE_KEY = "gate.scope"
# Suite names as the stacks declare them: a tier, a tier and a label, a bun
# script, an arduino target dir.
SUITE_NAMES = ("unit", "integration/fleet", "test:unit", "tests/native/unit")
# Probes no schema form generates: a non-string glob, a bare string where a
# list is wanted.
EXTRA_WRONG = (7, "clients/**", ["clients/**", 7])
NOT_A_TABLE = ("not-a-table", 7, ["clients/**"])


class _GateScopeSchemaCase(unittest.TestCase):

    def setUp(self):
        self.schema = load_schema(self)

    def table(self):
        tables = self.schema.get("tables")
        if not isinstance(tables, dict):
            self.fail("the schema states no top-level `tables` map")
        self.assertIn(TABLE_KEY, tables, f"the schema's `tables` names no {TABLE_KEY!r}")
        return tables[TABLE_KEY]


# --------------------------------------------------------------------------- #
# The schema's verdict, and the tables generated from it
# --------------------------------------------------------------------------- #
def _mapping(desc):
    values = desc.get("values")
    return values["mapping"] if isinstance(values, dict) and "mapping" in values else None


def _suites_ok(form, value):
    names = re.compile(form["names"])
    return isinstance(value, dict) and all(
        isinstance(name, str) and names.fullmatch(name) and values_ok(form["values"], item)
        for name, item in value.items())


def _field_ok(desc, value):
    form = _mapping(desc)
    if form is not None:
        return _suites_ok(form, value)
    return values_ok(desc["values"], value)


def _field_samples(desc):
    form = _mapping(desc)
    if form is None:
        return values_samples(desc["values"])
    lists = values_samples(form["values"])
    found = [{}] + [{SUITE_NAMES[0]: item} for item in lists]
    found.append(dict.fromkeys(SUITE_NAMES, lists[0]))
    found.append({SUITE_NAMES[0]: []})
    return found


def _field_wrong(desc):
    form = _mapping(desc)
    if form is None:
        return values_wrong(desc["values"]) + list(EXTRA_WRONG)
    lists = values_samples(form["values"])
    items = values_wrong(form["values"]) + list(EXTRA_WRONG)
    return ([WRONG_VALUE, 7, ["clients/**"]]
            + [{SUITE_NAMES[0]: item} for item in items]
            + [{name: lists[0]} for name in ("", "  ")])


def _complete(fields):
    return {name: next((s for s in _field_samples(desc) if s), _field_samples(desc)[0])
            for name, desc in fields.items()}


def _candidates(table):
    """`[(raw scope value, schema verdict)]`: a raw value that is a dict is
    written as the `[gate.scope]` table, any other as `[gate] scope = ...`."""
    fields = table["fields"]
    found = [{}]
    for name, desc in fields.items():
        found += [{name: v} for v in _field_samples(desc) + _field_wrong(desc)]
    complete = _complete(fields)
    found += [complete, {**complete, UNLISTED_FIELD: "kept"}]
    judged = []
    for raw in found:
        unlisted = set(raw) - set(fields)
        ok = (not (unlisted and table.get("closed"))
              and all(_field_ok(fields[n], v) for n, v in raw.items() if n in fields))
        judged.append((raw, ACCEPTED if ok else REFUSED))
    shape = table.get("shape") or {}
    judged += [(raw, shape.get("table_not_a_table")) for raw in NOT_A_TABLE]
    return judged


def _toml(raw):
    if not isinstance(raw, dict):
        return f"[gate]\nscope = {toml_value(raw)}\n"
    return "[gate.scope]\n" + "".join(
        f"{toml_key(k)} = {toml_value(v)}\n" for k, v in raw.items())


def _client_verdict(stack, project_dir):
    """`(verdict, answer)` for the table now written in `project_dir`."""
    core = client(stack)._axi()
    core.bind_project_dir(project_dir)
    try:
        answer = core.resolve_gate_scope_declaration()
    except core.DeclarationRefused:
        return REFUSED, None
    except Exception as escaped:  # noqa: BLE001 -- an escape is a disagreement
        return f"escaped {type(escaped).__name__}: {escaped}", None
    return (UNDECLARED if answer is None else ACCEPTED), answer


class EveryClientAgreesWithTheGateScopeTableTest(_GateScopeSchemaCase):

    def setUp(self):
        super().setUp()
        self.described = self.table()
        self.assertIsInstance(self.described.get("fields"), dict,
                              f"[{TABLE_KEY}] states no fields")
        self.candidates = _candidates(self.described)
        self.defaults = {name: desc.get("default")
                         for name, desc in self.described["fields"].items()}

    def test_the_generated_tables_include_both_verdicts(self):
        verdicts = [verdict for _, verdict in self.candidates]
        self.assertGreaterEqual(verdicts.count(ACCEPTED), 5, verdicts)
        self.assertGreaterEqual(verdicts.count(REFUSED), 10, verdicts)

    def assert_agrees(self, stack):
        project = new_project(self)
        disagreements = []
        for raw, expected in self.candidates:
            write_toml(project, _toml(raw))
            verdict, answer = _client_verdict(stack, project)
            if verdict != expected:
                disagreements.append(f"{raw!r}: schema {expected}, client {verdict}")
            elif verdict == ACCEPTED:
                wanted = {name: raw.get(name, default)
                          for name, default in self.defaults.items()}
                if answer != wanted:
                    disagreements.append(f"{raw!r}: read as {answer!r}, not {wanted!r}")
        self.assertEqual(disagreements, [],
                         f"{stack} disagrees with the schema's [{TABLE_KEY}] on "
                         f"{len(disagreements)} of {len(self.candidates)} tables")

    def assert_shape_rules(self, stack):
        project = new_project(self)
        shape = self.described.get("shape") or {}
        write_toml(project, UNPARSEABLE_TOML)
        verdict, _ = _client_verdict(stack, project)
        self.assertEqual(verdict, shape.get("file_does_not_parse"),
                         f"{stack}: a crucible.toml that does not parse")
        write_toml(project, "[gate]\nskip = [\"pr\"]\n")
        verdict, answer = _client_verdict(stack, project)
        self.assertEqual((verdict, answer), (UNDECLARED, None),
                         f"{stack}: no [gate.scope] declares none")

    def test_every_client_reads_and_refuses_as_the_schema_says(self):
        for stack in STACKS:
            with self.subTest(stack=stack):
                self.assert_agrees(stack)

    def test_every_client_follows_the_tables_shape_rules(self):
        for stack in STACKS:
            with self.subTest(stack=stack):
                self.assert_shape_rules(stack)


if __name__ == "__main__":
    unittest.main()
