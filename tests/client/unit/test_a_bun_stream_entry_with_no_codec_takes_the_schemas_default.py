"""A bun stream entry that names no codec takes the codec the declaration
schema gives as its default; one that states a codec is held to it.

The shipped `clients/crucible-declaration.schema.json` gives bun's
`stream.codec` a default, so a writer working from the schema alone learns
which codec a bun stream entry carries when it names none. The bun client's
entry reader (`_read_target_entry`, clients/bun-crucible.py) applies it.

What is pinned:
- the schema's bun `stream.codec` carries a non-blank default, is not
  required, and is still an open, board-listed name under `codecs.stream`;
- a stream entry of `{path: "env:CRUCIBLE_STREAM"}` alone, for each bun
  framework the schema allows, is read with no refusal, and its stream's codec
  is the schema's default;
- a stated codec stays the entry's codec, never replaced by the default;
- a stated but blank codec (`""` or spaces), or an explicit `null`, is still
  refused: only an absent codec takes the default;
- the default is read from the schema beside the client: a copy of the client
  laid out beside a schema giving another default applies that one, and a copy
  whose schema is missing, unparseable or gives no default still applies the
  shipped schema's default.

The default is read from the shipped schema in every test; no codec name is
kept here. The proof that the default is the codec the shipped reporters write
runs real reporters, and lives with the integration tests
(`test_a_bun_stream_entry_with_no_codec_streams_the_schemas_default`).

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_bun_stream_entry_with_no_codec_takes_the_schemas_default
"""

import copy
import importlib.util
import itertools
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from tests.client import client_script
from tests.client.declaration_schema_harness import SCHEMA_PATH, client, load_schema

ENTRY_KEY = "crucible.targets.test:e2e"
STREAM_PATH = "env:CRUCIBLE_STREAM"
STATED_CODEC = "a-stated-stream-codec"
SCRATCH_DEFAULT = "a-scratch-schemas-default-codec"
BUN_CLIENT = "bun-crucible.py"
# The core the client loads by path from its own directory, and the package
# data it reads beside itself.
CORE_FILES = "_crucible_*.py"
CORE_DATA = ("toon.py", "crucible.toml")
_COPIES = itertools.count()


def bun_entry_desc(schema):
    return schema["stacks"]["bun"]["entry"]


def stream_codec_desc(schema):
    return bun_entry_desc(schema)["fields"]["stream"]["fields"]["codec"]


class _SchemaDefaultCase(unittest.TestCase):

    def setUp(self):
        self.schema = load_schema(self)
        self.bun = client("bun")

    def schema_default(self):
        default = stream_codec_desc(self.schema).get("default")
        self.assertIsInstance(
            default, str,
            f"the schema's bun stream.codec gives no codec as its default; "
            f"descriptor={stream_codec_desc(self.schema)!r}")
        return default

    def frameworks(self):
        return list(bun_entry_desc(self.schema)["fields"]["framework"]["values"])

    def read(self, entry):
        return self.bun._read_target_entry(ENTRY_KEY, entry)


class TheSchemaGivesBunsStreamCodecADefaultTest(_SchemaDefaultCase):

    def test_the_stream_codec_has_a_non_blank_default(self):
        default = self.schema_default()
        self.assertEqual(default, default.strip(),
                         f"the default is a codec name with no padding: {default!r}")
        self.assertNotEqual(default, "", "the default names a codec")

    def test_the_stream_codec_is_not_required(self):
        self.assertIs(stream_codec_desc(self.schema).get("required"), False,
                      f"descriptor={stream_codec_desc(self.schema)!r}")

    def test_the_stream_codec_stays_an_open_board_listed_name(self):
        self.assertEqual(stream_codec_desc(self.schema).get("values"),
                         {"board-listed": "codecs.stream"},
                         "the codec stays any name the board lists under codecs.stream")


class AStreamEntryWithNoCodecIsReadAsTheDefaultTest(_SchemaDefaultCase):

    def test_an_entry_naming_only_the_stream_path_is_read_with_the_default_codec(self):
        default = self.schema_default()
        for framework in self.frameworks():
            entry = {"framework": framework, "stream": {"path": STREAM_PATH}}
            with self.subTest(framework=framework):
                target, refusal = self.read(entry)
                self.assertIsNone(refusal, f"entry={entry!r}")
                self.assertEqual(target["stream"], {"codec": default})
                self.assertEqual((target["framework"], target["junit"], target["console"]),
                                 (framework, None, None))

    def test_a_defaulted_entry_still_refuses_a_path_other_than_the_stream_variable(self):
        entry = {"framework": "vitest", "stream": {"path": "env:OTHER_STREAM"}}
        target, refusal = self.read(entry)
        self.assertIsNone(target)
        self.assertIn("env:OTHER_STREAM", refusal or "")

    def test_a_stated_codec_is_kept_not_replaced_by_the_default(self):
        default = self.schema_default()
        self.assertNotEqual(STATED_CODEC, default)
        entry = {"framework": "vitest",
                 "stream": {"codec": STATED_CODEC, "path": STREAM_PATH}}
        target, refusal = self.read(entry)
        self.assertIsNone(refusal, f"entry={entry!r}")
        self.assertEqual(target["stream"], {"codec": STATED_CODEC})


class AStatedBlankCodecIsStillRefusedTest(_SchemaDefaultCase):

    def test_a_blank_or_spaces_codec_is_refused_naming_the_codec(self):
        for blank in ("", "   "):
            entry = {"framework": "vitest", "stream": {"codec": blank, "path": STREAM_PATH}}
            with self.subTest(codec=blank):
                target, refusal = self.read(entry)
                self.assertIsNone(target, f"a blank codec never takes the default; entry={entry!r}")
                self.assertIsInstance(refusal, str)
                self.assertIn(ENTRY_KEY, refusal)
                self.assertIn("codec", refusal)

    def test_an_explicit_null_codec_is_refused_naming_the_codec(self):
        entry = {"framework": "vitest", "stream": {"codec": None, "path": STREAM_PATH}}
        target, refusal = self.read(entry)
        self.assertIsNone(target, f"a null codec never takes the default; entry={entry!r}")
        self.assertIsInstance(refusal, str)
        self.assertIn(ENTRY_KEY, refusal)
        self.assertIn("codec", refusal)


class TheDefaultIsReadFromTheSchemaBesideTheClientTest(_SchemaDefaultCase):
    """A copy of the client, laid out as an install's `clients/` in a scratch
    directory, reads the schema that sits beside it."""

    def copied_client(self, schema_text=None):
        """The bun client and the core it loads beside itself, copied from the
        suite's test install into `<scratch>/clients/`, beside a schema
        holding `schema_text` (none when None); the client loaded in process."""
        scratch = Path(tempfile.mkdtemp(prefix="bun-codec-default-"))
        self.addCleanup(shutil.rmtree, scratch, ignore_errors=True)
        clients = scratch / "clients"
        clients.mkdir()
        installed = client_script(BUN_CLIENT).parent
        for source in [installed / BUN_CLIENT, *sorted(installed.glob(CORE_FILES)),
                       *(installed / name for name in CORE_DATA)]:
            if source.is_file():
                shutil.copyfile(source, clients / source.name)
        if schema_text is not None:
            (clients / SCHEMA_PATH.name).write_text(schema_text, encoding="utf-8")
        spec = importlib.util.spec_from_file_location(
            f"bun_codec_default_copy_{next(_COPIES)}", str(clients / BUN_CLIENT))
        assert spec is not None and spec.loader is not None, clients
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def schema_with_codec(self, change):
        """The shipped schema, its bun `stream.codec` descriptor changed by
        `change`, as JSON text."""
        schema = copy.deepcopy(self.schema)
        change(stream_codec_desc(schema))
        return json.dumps(schema)

    def applied_default(self, module):
        entry = {"framework": "vitest", "stream": {"path": STREAM_PATH}}
        target, refusal = module._read_target_entry(ENTRY_KEY, entry)
        self.assertIsNone(refusal, f"entry={entry!r}")
        return target["stream"]["codec"]

    def test_a_schema_giving_another_default_is_the_default_applied(self):
        self.assertNotEqual(SCRATCH_DEFAULT, self.schema_default())
        text = self.schema_with_codec(lambda desc: desc.update(default=SCRATCH_DEFAULT))
        self.assertEqual(self.applied_default(self.copied_client(text)), SCRATCH_DEFAULT)

    def test_a_schema_that_cannot_give_a_default_falls_back_to_the_shipped_default(self):
        shipped = self.schema_default()
        unreadable = {
            "missing": None,
            "unparseable": "{\"stacks\": ",
            "without a default": self.schema_with_codec(lambda desc: desc.pop("default")),
        }
        for case, text in unreadable.items():
            with self.subTest(schema=case):
                self.assertEqual(self.applied_default(self.copied_client(text)), shipped)


if __name__ == "__main__":
    unittest.main()
