"""The declaration schema that gives bun's stream codec a default is a newer
version than every committed schema that gives it none.

A writer reads `version` to know which declaration it holds, so the schema
that starts naming a default for bun's `stream.codec` must state a version no
earlier schema stated. The installed manifest names the shipped schema's
version (its own tests, `test_the_installer_ships_the_declaration_schema`).

How it is proved, pinning no number: every committed revision of
`clients/crucible-declaration.schema.json` is read from this repo's git
history (`git log` over the file, then `git cat-file --batch` for each
revision's blob). The revisions whose bun `stream.codec` gives no default are
collected; the shipped schema's `version` is greater than each of theirs. The
proof needs the file's history: a clone holding no revision without the
default fails it, naming why.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.integration.test_the_schema_naming_buns_default_stream_codec_is_a_newer_version
"""

import json
import subprocess
import unittest

from tests.client.declaration_schema_harness import SCHEMA_PATH, load_schema
from tests.client.live_run_harness import REPO_ROOT

GIT_TIMEOUT = 60


def bun_codec_default(schema):
    """The default a schema gives bun's `stream.codec`, or None for a schema
    with no such field or no default."""
    try:
        desc = schema["stacks"]["bun"]["entry"]["fields"]["stream"]["fields"]["codec"]
    except (KeyError, TypeError):
        return None
    return desc.get("default") if isinstance(desc, dict) else None


def committed_schemas(case):
    """`[(commit, parsed schema)]` for every committed revision of the schema."""
    rel = SCHEMA_PATH.resolve().relative_to(REPO_ROOT.resolve()).as_posix()
    log = subprocess.run(["git", "log", "--format=%H", "--", rel], cwd=REPO_ROOT,
                         capture_output=True, text=True, timeout=GIT_TIMEOUT, check=False)
    case.assertEqual(log.returncode, 0, f"git log failed: {log.stderr!r}")
    commits = log.stdout.split()
    request = "".join(f"{commit}:{rel}\n" for commit in commits).encode("utf-8")
    batch = subprocess.run(["git", "cat-file", "--batch"], cwd=REPO_ROOT, input=request,
                           capture_output=True, timeout=GIT_TIMEOUT, check=False)
    case.assertEqual(batch.returncode, 0, f"git cat-file failed: {batch.stderr!r}")
    out, at, revisions = batch.stdout, 0, []
    for commit in commits:
        header_end = out.index(b"\n", at)
        header = out[at:header_end].decode("utf-8").split()
        if len(header) != 3 or header[1] != "blob":
            at = header_end + 1
            continue
        size = int(header[2])
        body = out[header_end + 1:header_end + 1 + size]
        at = header_end + 1 + size + 1
        try:
            parsed = json.loads(body.decode("utf-8"))
        except ValueError:
            continue
        if isinstance(parsed, dict):
            revisions.append((commit, parsed))
    return revisions


class TheSchemaNamingBunsDefaultStreamCodecIsANewerVersionTest(unittest.TestCase):

    def test_the_shipped_version_is_newer_than_every_committed_schema_without_the_default(self):
        shipped = load_schema(self)
        self.assertIsInstance(bun_codec_default(shipped), str,
                              "the shipped schema gives bun's stream.codec a default")
        version = shipped.get("version")
        if not isinstance(version, int):
            raise self.failureException(f"the shipped version is an integer: {version!r}")
        without = [(commit[:10], schema.get("version"))
                   for commit, schema in committed_schemas(self)
                   if bun_codec_default(schema) is None]
        self.assertNotEqual(
            without, [],
            "the schema's git history holds no revision without bun's default stream "
            "codec; this proof needs the file's history (a full clone)")
        not_older = [(commit, v) for commit, v in without
                     if not (isinstance(v, int) and v < version)]
        self.assertEqual(not_older, [],
                         f"every committed schema giving bun's stream.codec no default "
                         f"states a version older than the shipped {version}")


if __name__ == "__main__":
    unittest.main()
