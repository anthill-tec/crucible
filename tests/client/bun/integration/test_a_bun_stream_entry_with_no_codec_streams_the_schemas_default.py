"""A bun stream entry that names no codec runs, and streams under the codec the
declaration schema gives as its default -- the codec the shipped reporters
write.

Two proofs, each on real runs:

- THE DEFAULT IS WHAT THE REPORTERS WRITE. A scratch copy of the committed
  Vitest fixture, and one of the committed playwright-bdd fixture, are run on
  the real runners with the shipped reporter handed in (`CRUCIBLE_REPORTERS`,
  `CRUCIBLE_STREAM`), as the reporters' own tests run them. Each stream the
  reporter wrote is decoded by every record stream codec the board registers
  (`codecs` and `isRecordStreamCodec`, src/codecs/index.ts). The codec the
  reporter writes is the one that decodes its stream complete, to the counts
  the stream's own `run-end` states. That codec, and only that one, is the
  schema's default for bun's `stream.codec`.
- THE CLIENT STREAMS UNDER IT. A scratch copy of the Vitest fixture declares
  `test:vitest` a marked `vitest` target with `stream = {path:
  "env:CRUCIBLE_STREAM"}` and no codec. It is run on the real `bun` and Vitest
  through the REAL `clients/bun-crucible.py` (`test`) as an OS subprocess,
  against `TargetsBoard` (tests/client/bun_targets_harness.py), whose health
  lists every record stream codec the stand-in board holds. The runner is
  spawned, the run's stream is held under the schema's default, every
  fixture test reaches the held stream, and the run is closed by its stream
  under that codec, with no report and no other filing.

The default is read from the shipped schema; no codec name is kept here.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.bun.integration.test_a_bun_stream_entry_with_no_codec_streams_the_schemas_default
"""

import json
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from typing import ClassVar

from tests.client import playwright_reporter_scratch as playwright
from tests.client import vitest_reporter_scratch as vitest
from tests.client.bun_targets_harness import (
    AGENT,
    BUN_CLIENT,
    CLOSE,
    COMPILE,
    PARSED,
    PROJECT_KEY,
    RUN_ID,
    Drive,
    TargetsBoard,
    client_env,
)
from tests.client.declaration_schema_harness import SCHEMA_PATH
from tests.client.live_run_harness import (
    REPO_ROOT,
    STREAM_CODECS,
    install_project,
)

STREAM_PATH = "env:CRUCIBLE_STREAM"
COUNT_KEYS = ("total", "passed", "failed", "pending")

# Every record stream codec the board registers, each decoding the same text.
_DECODE_SCRIPT = (
    "import { codecs, isRecordStreamCodec } from "
    + json.dumps(str(REPO_ROOT / "src" / "codecs" / "index.ts")) + ";\n"
    'const text = await Bun.file(process.env["STREAM_TO_DECODE"] ?? "").text();\n'
    "const decoded = {};\n"
    "for (const [name, codec] of codecs) {\n"
    "  if (!isRecordStreamCodec(name)) continue;\n"
    "  try {\n"
    "    const run = await codec.parse(text);\n"
    "    decoded[name] = { summary: run.summary, incomplete: run.incomplete ?? null };\n"
    "  } catch (error) {\n"
    "    decoded[name] = { error: String(error) };\n"
    "  }\n"
    "}\n"
    "console.log(JSON.stringify(decoded));\n"
)

# The committed Vitest fixture's own tests.
VITEST_FIXTURE_CASES = {vitest.FIXTURE_PASSING_CASE, vitest.FIXTURE_FAILING_CASE,
                        vitest.FIXTURE_RUNTIME_CASE, vitest.FIXTURE_ALPHA,
                        vitest.FIXTURE_BETA}


def schema_default(case):
    """The default the shipped schema gives bun's `stream.codec`; the test
    fails naming the descriptor when it gives none."""
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    desc = schema["stacks"]["bun"]["entry"]["fields"]["stream"]["fields"]["codec"]
    default = desc.get("default")
    case.assertIsInstance(default, str,
                          f"the schema's bun stream.codec gives no default; descriptor={desc!r}")
    return default


def run_end_counts(case, events):
    """The counts the stream's last `run-end` states; the test fails when the
    stream holds none."""
    ends = [e for e in events if e.get("event") == "run-end"]
    if not ends:
        raise case.failureException(f"the stream ends with no run-end: {events[-3:]!r}")
    return {key: ends[-1].get(key) for key in COUNT_KEYS}


def codecs_that_decode(case, bun, stream_path, events):
    """The board's record stream codecs that decode the stream at
    `stream_path` complete, to the counts its own `run-end` states."""
    decoded = subprocess.run([bun, "-e", _DECODE_SCRIPT], cwd=REPO_ROOT,
                             env=client_env(STREAM_TO_DECODE=str(stream_path)),
                             capture_output=True, text=True, timeout=vitest.TIMEOUT,
                             check=False)
    case.assertEqual(decoded.returncode, 0, f"stderr={decoded.stderr[-2000:]!r}")
    by_codec = json.loads(decoded.stdout.strip().splitlines()[-1])
    stated = run_end_counts(case, events)
    case.assertGreater(stated["total"], 0, f"the reporter streamed tests: {stated!r}")
    return sorted(
        name for name, run in by_codec.items()
        if run.get("error") is None and run.get("incomplete") is None
        and {key: (run.get("summary") or {}).get(key) for key in COUNT_KEYS} == stated)


# ── the default is the codec the shipped reporters write ───────────────────


class TheDefaultIsTheCodecTheVitestReporterWritesTest(unittest.TestCase):

    scratch: ClassVar[str]
    project: ClassVar[str]
    stream: ClassVar[str]
    bun: ClassVar[str]
    result: ClassVar[subprocess.CompletedProcess | None]

    @classmethod
    def setUpClass(cls):
        cls.scratch, cls.project = vitest.scratch_fixture("bun-default-codec-vitest-")
        reports = os.path.join(cls.scratch, "reports")
        os.makedirs(reports)
        cls.stream = os.path.join(reports, vitest.STREAM_FILE_NAME)
        cls.bun = shutil.which("bun") or ""
        cls.result = (vitest.run_fixture_vitest(cls.bun, cls.project, vitest.REPORTERS_DIR,
                                                cls.stream)
                      if cls.bun else None)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.scratch, ignore_errors=True)

    def setUp(self):
        vitest.require_vitest_toolchain(self)

    def test_the_one_codec_decoding_the_vitest_reporters_stream_is_the_schemas_default(self):
        events = vitest.stream_events(self, self.stream, self.result)
        decoders = codecs_that_decode(self, self.bun, self.stream, events)
        self.assertEqual(decoders, [schema_default(self)],
                         "the schema's default is the codec the shipped Vitest reporter "
                         "writes, and no other board codec decodes its stream")


class TheDefaultIsTheCodecThePlaywrightReporterWritesTest(unittest.TestCase):

    scratch: ClassVar[str]
    project: ClassVar[str]
    stream: ClassVar[str]
    bun: ClassVar[str]
    result: ClassVar[subprocess.CompletedProcess | None]

    @classmethod
    def setUpClass(cls):
        cls.scratch, cls.project = playwright.scratch_fixture("bun-default-codec-playwright-")
        reports = os.path.join(cls.scratch, "reports")
        os.makedirs(reports)
        cls.stream = os.path.join(reports, playwright.STREAM_FILE_NAME)
        cls.bun = shutil.which("bun") or ""
        cls.result = (playwright.run_fixture_playwright(cls.bun, cls.project,
                                                        playwright.REPORTERS_DIR, cls.stream)
                      if cls.bun else None)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.scratch, ignore_errors=True)

    def setUp(self):
        playwright.require_playwright_toolchain(self)

    def test_the_one_codec_decoding_the_playwright_reporters_stream_is_the_schemas_default(self):
        events = playwright.stream_events(self, self.stream, self.result)
        decoders = codecs_that_decode(self, self.bun, self.stream, events)
        self.assertEqual(decoders, [schema_default(self)],
                         "the schema's default is the codec the shipped Playwright reporter "
                         "writes, and no other board codec decodes its stream")


# ── the client streams a codec-less entry under the default ────────────────


def declare_codecless_stream_target(project):
    """`test:vitest` the scratch copy's one marked `crucible.targets` entry: a
    `vitest` stream naming its path and no codec."""
    manifest_path = Path(project, "package.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["crucible"] = {"targets": {vitest.VITEST_SCRIPT: {
        "framework": "vitest", "stream": {"path": STREAM_PATH}, "test": True}}}
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")


def drive_client(bun, project, board):
    """`bun-crucible.py test` in the scratch copy, filing to `board`."""
    install_project(project, board.url, PROJECT_KEY)
    cmd = [sys.executable, str(BUN_CLIENT), "test", "--agent", AGENT,
           "--project-dir", project, "--package-dir", project, "--bun", bun,
           "--reports", "reports"]
    result = subprocess.run(cmd, cwd=project, env=client_env(NO_COLOR="1", FORCE_COLOR="0"),
                            capture_output=True, text=True, timeout=vitest.TIMEOUT, check=False)
    return Drive(result.returncode, result.stdout, result.stderr)


def held_events(board):
    events = []
    for line in board.held_stream(RUN_ID).splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict):
            events.append(event)
    return events


class ACodeclessVitestEntryStreamsUnderTheSchemasDefaultTest(unittest.TestCase):

    scratch: ClassVar[str]
    project: ClassVar[str]
    bun: ClassVar[str]
    board: ClassVar[TargetsBoard]
    drive: ClassVar[Drive]

    @classmethod
    def setUpClass(cls):
        cls.scratch, cls.project = vitest.scratch_fixture("bun-default-codec-client-")
        cls.bun = shutil.which("bun") or ""
        cls.board = TargetsBoard(stream=STREAM_CODECS)
        # Without bun nothing runs; `setUp` then fails every test naming why.
        cls.drive = Drive(None, "", "no run: bun is missing")
        if cls.bun:
            declare_codecless_stream_target(cls.project)
            cls.drive = drive_client(cls.bun, cls.project, cls.board)

    @classmethod
    def tearDownClass(cls):
        cls.board.close()
        shutil.rmtree(cls.scratch, ignore_errors=True)

    def setUp(self):
        vitest.require_vitest_toolchain(self)

    def closes(self):
        return [body for path, body in self.board.posts() if path == CLOSE]

    def test_the_run_is_not_refused_and_its_stream_is_held_under_the_default(self):
        default = schema_default(self)
        self.assertEqual(self.board.stream_codec_of(RUN_ID), default,
                         f"the run's stream is held under the schema's default; "
                         f"posts={self.board.posts()!r}; {self.drive.diag()}")

    def test_every_fixture_test_reaches_the_held_stream(self):
        events = held_events(self.board)
        names = [e.get("name") for e in events if e.get("event") == "test-end"]
        self.assertEqual(sorted(names), sorted(VITEST_FIXTURE_CASES),
                         f"each fixture test is streamed exactly once; {self.drive.diag()}")
        self.assertEqual(run_end_counts(self, events)["total"], len(VITEST_FIXTURE_CASES))

    def test_the_run_is_closed_by_its_stream_under_the_default(self):
        default = schema_default(self)
        closes = self.closes()
        self.assertEqual(len(closes), 1, f"posts={self.board.posts()!r}; {self.drive.diag()}")
        close = closes[0] or {}
        self.assertEqual((close.get("runId"), close.get("codec"), close.get("framework")),
                         (RUN_ID, default, "vitest"), f"close={close!r}")
        self.assertNotIn("data", close, f"a stream close sends no report; close={close!r}")
        filed = [body for path, body in self.board.posts() if path in (COMPILE, PARSED)]
        self.assertEqual(filed, [], f"nor is it filed any other way; {self.drive.diag()}")


if __name__ == "__main__":
    unittest.main()
