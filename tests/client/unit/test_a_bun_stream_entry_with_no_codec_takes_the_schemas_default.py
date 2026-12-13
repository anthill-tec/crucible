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
- a stated but blank codec (`""` or spaces) is still refused: only an absent
  codec takes the default.

The default is read from the shipped schema in every test; no codec name is
kept here. The proof that the default is the codec the shipped reporters write
runs real reporters, and lives with the integration tests
(`test_a_bun_stream_entry_with_no_codec_streams_the_schemas_default`).

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_bun_stream_entry_with_no_codec_takes_the_schemas_default
"""

import unittest

from tests.client.declaration_schema_harness import client, load_schema

ENTRY_KEY = "crucible.targets.test:e2e"
STREAM_PATH = "env:CRUCIBLE_STREAM"
STATED_CODEC = "a-stated-stream-codec"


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


if __name__ == "__main__":
    unittest.main()
