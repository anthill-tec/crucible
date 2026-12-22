"""The session report schema ships beside the clients, states its version and
describes each verb's report; the schema and the verbs agree, so neither can
drift from the other.

The schema is a plain JSON descriptor, like the declaration schema:

    {"version": <int>, "description": …,
     "verbs": {"<verb>": {"description": …,
                          "fields": {"<field>": <descriptor>, …}}, …}}

A descriptor gives the field's `type` (`string`, `integer`, `number` or
`object`), and optionally the exact `values` it may take, its `min`, whether it
is `required`, and for an object its own `fields`.

- Every verb's report is described, and each of its fields is typed.
- Field by field, a JSON report built from the schema's own descriptors (its
  required fields, then one more) is accepted by every client and sent as
  given.
- Every field a verb sends when its report is given by flags is a field the
  schema describes for that verb, nested fields included.

Every drive is a real subprocess of a client from a scratch copy of the fleet,
against a recording double of the board's session routes.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_the_session_report_schema_and_the_verbs_agree
"""

import shutil
import unittest

from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.session_verbs_harness import (
    FULL_REPORTS,
    SESSION_VERBS,
    STARTED_SESSION,
    SessionBoard,
    body_for,
    drive,
    flags_for,
    make_session_project,
    read_schema,
    scratch_dir,
    why,
    write_report,
)

AGENT = "schema-agreement-agent"

#: The types a descriptor may give.
DESCRIPTOR_TYPES = ("string", "integer", "number", "object")

#: The body keys that name the project and the session, not the report.
TARGET_KEYS = ("projectKey", "agentId", "session")


def value_for(name, descriptor):
    """A value the descriptor admits, built from the descriptor alone."""
    values = descriptor.get("values")
    if values:
        return values[-1]
    kind = descriptor.get("type")
    if kind == "object":
        return {sub: value_for(sub, inner)
                for sub, inner in (descriptor.get("fields") or {}).items()}
    if kind == "integer":
        return int(descriptor.get("min", 0)) + 7
    if kind == "number":
        return float(descriptor.get("min", 0)) + 2.5
    return f"schema-{name}"


def leaf_paths(value, prefix=()):
    """Every path to a non-object value in `value`."""
    if isinstance(value, dict):
        paths = []
        for key, inner in value.items():
            paths += leaf_paths(inner, prefix + (key,))
        return paths
    return [prefix]


def described(fields, path):
    """Whether `path` names a field the descriptors describe."""
    descriptor = None
    for key in path:
        if not isinstance(fields, dict) or key not in fields:
            return False
        descriptor = fields[key]
        fields = descriptor.get("fields") if isinstance(descriptor, dict) else None
    return descriptor is not None


class TheSchemaDescribesEachVerbsReportTest(unittest.TestCase):

    def test_the_schema_states_its_version_and_types_every_field_of_every_verb(self):
        schema = read_schema(self)
        self.assertIs(type(schema["version"]), int)
        self.assertIsInstance(schema.get("verbs"), dict, f"schema={schema!r}")
        for verb in SESSION_VERBS:
            with self.subTest(verb=verb):
                entry = schema["verbs"].get(verb)
                self.assertIsInstance(entry, dict, f"{verb} is described: {schema['verbs']!r}")
                fields = entry.get("fields")
                self.assertIsInstance(fields, dict, f"{verb}: {entry!r}")
                self.assertTrue(fields, f"{verb} describes its fields: {entry!r}")
                pending = list(fields.items())
                while pending:
                    name, descriptor = pending.pop()
                    self.assertIn(descriptor.get("type"), DESCRIPTOR_TYPES,
                                  f"{verb}.{name}: {descriptor!r}")
                    pending += list((descriptor.get("fields") or {}).items())

    def test_the_schema_describes_every_field_of_each_verbs_full_report(self):
        schema = read_schema(self)
        for verb in SESSION_VERBS:
            fields = (schema.get("verbs") or {}).get(verb, {}).get("fields") or {}
            for path in leaf_paths(FULL_REPORTS[verb]):
                with self.subTest(verb=verb, field=".".join(path)):
                    self.assertTrue(described(fields, path),
                                    f"{verb}: {'.'.join(path)} is not described in {fields!r}")


class TheSchemaAndTheVerbsAgreeTest(unittest.TestCase):

    board: SessionBoard
    fleet: ScratchFleet

    @classmethod
    def setUpClass(cls):
        cls.board = SessionBoard()
        try:
            cls.fleet = ScratchFleet(cls.board.base_url)
        except BaseException:
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.fleet.close()
        cls.board.close()

    def setUp(self):
        self.board.reset()
        self.root = make_session_project(self.board.base_url)
        self.addCleanup(shutil.rmtree, self.root, True)
        self.scratch = scratch_dir(self)

    def test_a_report_built_from_the_schemas_own_fields_is_accepted_field_by_field(self):
        schema = read_schema(self)
        for verb in SESSION_VERBS:
            fields = (schema.get("verbs") or {}).get(verb, {}).get("fields") or {}
            self.assertTrue(fields, f"the schema describes {verb}'s fields")
            required = {name: value_for(name, d) for name, d in fields.items()
                        if d.get("required") is True}
            for name, descriptor in fields.items():
                report = {**required, name: value_for(name, descriptor)}
                for client in CLIENT_SCRIPTS:
                    with self.subTest(verb=verb, field=name, client=client):
                        self.board.reset()
                        path = write_report(self.scratch, f"{client}-{verb}-{name}.json",
                                            {"version": schema["version"], **report})
                        result, axi = drive(self.fleet.script(client), verb, self.root,
                                            "--agent", AGENT, "--report", str(path))
                        context = f"{client} {verb} {name}: {why(result, axi)}"
                        self.assertEqual(result.returncode, 0, context)
                        self.assertIs(axi.get("ok"), True, context)
                        self.assertEqual(self.board.posts(verb),
                                         [body_for(report, {"agentId": AGENT})], context)

    def test_every_field_a_verb_sends_by_flags_is_a_field_its_schema_describes(self):
        schema = read_schema(self)
        for client in CLIENT_SCRIPTS:
            for verb in SESSION_VERBS:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    result, axi = drive(self.fleet.script(client), verb, self.root,
                                        "--agent", AGENT,
                                        *flags_for(verb, FULL_REPORTS[verb]))
                    context = f"{client} {verb}: {why(result, axi)}"
                    self.assertEqual(axi.get("session"), STARTED_SESSION, context)
                    posts = self.board.posts(verb)
                    self.assertEqual(len(posts), 1, context)
                    sent = {k: v for k, v in posts[0].items() if k not in TARGET_KEYS}
                    self.assertEqual(sent, FULL_REPORTS[verb], context)
                    fields = schema["verbs"][verb]["fields"]
                    for path in leaf_paths(sent):
                        self.assertTrue(described(fields, path),
                                        f"{client} {verb} sends {'.'.join(path)}, "
                                        f"which the schema does not describe")


if __name__ == "__main__":
    unittest.main()
