"""CR-CRU-107 §S1 (cycle 367 RED) -- the HELP and the `next` START TEMPLATE
teach one label per flag.

Acceptance criteria pinned VERBATIM from
docs/changes/CR-CRU-107-a-cycle-label-list-refuses-the-wrong-delimiter.md:

  AC7 -- "`plan-file --help` on each of the five clients shows `--cycle` as
  repeatable and names it before `--cycles`, and `--cycles`' own help says it
  is the legacy comma-split form. The five help strings are byte-identical to
  each other, as they are today."

  AC8 -- "`_next_start_help`'s emitted template uses `--cycle`, so the `next`
  verb's `help[]` hands back a call that cannot be mis-delimited. Asserted on
  the shared function and on the `next` envelope of at least one client."

And the requirement behind them, §S1: "`--cycle` is the canonical form. It is
what `plan-file --help` shows first, and what the `next` verb's start template
emits (`_next_start_help`, which today prints `--cycles \"<c1,c2>\"`)."

WHAT IS DRIVEN, and why no assertion here reads client SOURCE:
  * AC8 -- the shared `_next_start_help` is called directly, AND one client's
    `next` verb is driven for real with its `_get` board read MOCKED, so the
    template is asserted where an orchestrator actually copies it from: the
    `help[]` of a decoded TOON envelope. The live board on :3849 is never
    touched.

ORDERING, one form only (the dispatch asked for a ruling): "appears before"
is asserted on the RENDERED `--help` ORDERING, not on declaration order.
Declaration order is a source fact that only matters because argparse happens
to render in it today; the criterion is about what a reader hits first, and a
formatter change (sorted options, a custom formatter, an argument group) would
leave declaration order green while the reader still meets the legacy flag
first. Rendered order is also strictly stronger: it can only hold if the
declaration order that feeds it holds. Asserting both would pin the same fact
twice and pin argparse's internals as a bonus.

BYTE-IDENTICAL, made precise: the five parsers align their help COLUMN to
their own longest flag (`--project-dir PROJECT_DIR` on one client,
`--maven-dir MAVEN_DIR` on another), so the rendered blocks differ in run
lengths of spaces for reasons that have nothing to do with the copy. What AC7
calls byte-identical is the COPY, so each entry's body is compared with its
internal whitespace runs collapsed -- wrapping is a rendering artefact of the
terminal width, the words are the contract.

BUN'S MODULE-DOCSTRING VERB TABLE (`clients/bun-crucible.py`'s own module
docstring, which reads
`plan-file  File a cycle plan: --cr, --title, one --cycle "<label>" per cycle
→`) is deliberately NOT asserted here. MEASURED at `a7fe101`, when that line
still carried the superseded `--cycles` spelling: `bun-crucible.py --help`
renders `_CLI_DESCRIPTION`, never `__doc__` -- CR-CRU-097 §S2 severed that
wiring on purpose ("deliberately NOT `__doc__`", the comment above
`_CLI_DESCRIPTION` in `clients/bun-crucible.py`), and a drive of the root help finds zero
occurrences of the table's own wording (re-measured 2026-09-17: `per cycle`
appears nowhere in the rendered help, which spells the same verb as "File a
cycle plan; prints the ASSIGNED numeric cycle ids"). It is a design record,
not user-visible output, so a test asserting on it would pin prose. GREEN duly
made that comment-only correction, which is why the line quoted above is the
repeatable form and the only `--cycles` left in that client is the argparse
flag itself (the `plan-file` subparser's `--cycles` in `main`
(`clients/bun-crucible.py`)).

RED phase, against `a7fe101`:
  * every client renders `--cycles` BEFORE `--cycle` (measured: the options
    block lists `--cycles CYCLES` then `--cycle CYCLE` on all five), so the
    ordering test fails five for five;
  * no client's `--cycles` help says legacy -- all five render
    `Comma-separated cycle labels, e.g. "a,b,c".` -- so the legacy test fails
    five for five;
  * `_next_start_help` emits `--cycles "<c1,c2>"`
    (`clients/_crucible_axi.py` at `a7fe101`), so both AC8 shared-function tests
    and the driven-envelope test fail.
The two tests that PASS ON ARRIVAL are stated as such in their docstrings:
cycle 366 already shipped a repeatable-flag help string, byte-identical across
the five. They are kept because GREEN edits exactly those strings.

Invocation:
    python3 -m pytest tests/client/unit/test_plan_file_cycle_flag_help.py -q
Fallback:
    python3 tests/client/unit/test_plan_file_cycle_flag_help.py
"""

import contextlib
import importlib.util
import io
import os
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
)
from tests.client import TEST_INSTALL_CLIENTS

REPO_ROOT = Path(__file__).resolve().parents[3]
CLIENTS_DIR = TEST_INSTALL_CLIENTS

CLIENT_FILES = {
    "arduino": CLIENTS_DIR / "arduino-crucible.py",
    "bun": CLIENTS_DIR / "bun-crucible.py",
    "mvn": CLIENTS_DIR / "mvn-crucible.py",
    "python": CLIENTS_DIR / "python-crucible.py",
    "rust": CLIENTS_DIR / "rust-crucible.py",
    "go": CLIENTS_DIR / "go-crucible.py",
    "eda": CLIENTS_DIR / "eda-crucible.py",
}

TOON_PATH = CLIENTS_DIR / "toon.py"
# CR-CRU-098 — the frozen `GET …/next` answers. Loaded by PATH off REPO_ROOT,
# never imported by package, so a re-rooted copy of this file still finds it.
NEXT_ORACLE_PATH = REPO_ROOT / "tests" / "client" / "cr098_next_oracle.py"

PLAN_FILE_VERB = "plan-file"
REPEATABLE_FLAG = "--cycle"
LEGACY_FLAG = "--cycles"

# The fixture CR the `next` fixtures name. A namespace that belongs to no
# project, held in a constant so no assertion below spells a CR id at all.
FIXTURE_CR = "CR-AAA-7"
FIXTURE_WAVE = "5"

# The repeatable flag carrying its OWN quoted placeholder label.
_REPEATABLE_WITH_LABEL = re.compile(r'--cycle(?![-\w])\s+"<[^"]+>"')


def _load_module(path, name):
    if not path.exists():
        raise unittest.SkipTest(f"{path} not found")
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv, prog):
    """`module.main()` with `sys.argv` patched. Only SystemExit is caught --
    `--help` exits 0 through it -- so any other exception surfaces as an
    ERROR rather than being scored as a help string."""
    stdout, stderr = io.StringIO(), io.StringIO()
    with mock.patch.object(sys, "argv", [prog] + argv):
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            try:
                module.main()
                code = 0
            except SystemExit as e:
                if e.code is None:
                    code = 0
                elif isinstance(e.code, int):
                    code = e.code
                else:
                    code = 1
    return code, stdout.getvalue(), stderr.getvalue()


# CR-CRU-098 C3 — `NextStartTemplateTeachesTheCanonicalFlagTest` (its two tests,
# `test_the_start_template_hands_back_the_repeatable_flag_and_no_comma_split_one`
# and `test_the_start_template_shows_the_flag_repeated_with_its_own_label`) was
# deleted here: it called `_next_start_help`, which AC10 removes from the client.
# Both are PORTED to tests/unit/next-resolver.test.ts (AC5 group, "NEXT's start template
# hands back the repeatable --cycle form ...") against the server's template.


class NextEnvelopeCarriesTheCanonicalFlagTest(unittest.TestCase):
    """AC8 -- "asserted ... on the `next` envelope of at least one client".
    The shared function is not the wire: what an orchestrator reads is the
    decoded `help[]` of a real client's `next` envelope, reached through that
    client's own dispatch, ops seam and emitter."""

    CLIENT = "bun"
    PROJECT_KEY = "test-key-cycle-flag-help"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID",
                "WORKFLOW_CYCLE", "WORKFLOW_TRACK")

    def setUp(self):
        self.module = _load_module(
            CLIENT_FILES[self.CLIENT], "cycle_flag_next_client_under_test")
        self.toon = _load_module(TOON_PATH, "toon_under_test_for_cycle_flag_help")
        self.next_oracle = _load_module(
            NEXT_ORACLE_PATH, "next_oracle_for_cycle_flag_help")
        self.tmpdir = tempfile.mkdtemp(prefix="cycle-flag-help-")
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
        # `next` names the board it read when a read fails: declare one in
        # the project it works in. `_get` is patched, so it is never contacted.
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "bun-crucible.py")
        self._saved_env = {k: os.environ.get(k) for k in self.ENV_KEYS}
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _queue(self):
        # The board, as the queue read publishes it: `tracks` BESIDE `entries`
        # (`declaredTracks`). These entries declare no `track`, so the declared
        # list is empty. Since CR-CRU-098 `next` reads the server's answer for
        # this board off `…/next` (`_board` below), not this payload itself.
        return {"ok": True, "tracks": [], "entries": [
            {"cr": FIXTURE_CR, "wave": FIXTURE_WAVE, "dependsOn": [],
             "status": "PENDING", "seq": 10},
        ]}

    def _next_answer(self, path):
        queue = self._queue()
        _status, body = self.next_oracle.route_answer(
            queue["entries"], queue["tracks"], self.next_oracle.scope_of(path))
        return body

    def _board(self, path):
        """Every board GET. `…/next` answers what the route publishes for
        `_queue()`'s board (the frozen record, CR-CRU-098); any other read
        fails exactly as an unrouted path does."""
        if path.split("?", 1)[0].endswith("/next"):
            return self._next_answer(path)
        return {"ok": False, "error": f"HTTP 404: no stub for {path}"}

    def test_the_next_envelope_help_hands_back_the_repeatable_flag(self):
        """AC8 on the wire. The board GET is MOCKED -- the running board on
        :3849 is never read -- and the POST seam is mocked shut so a `next`
        that ever wrote would be visible rather than silently tolerated."""
        with mock.patch.object(self.module, "_get", side_effect=self._board,
                               create=True), \
             mock.patch.object(self.module, "_post", return_value={"ok": True},
                               create=True) as post_mock:
            code, out, err = _run_main(
                self.module, ["next", "--project-dir", self.tmpdir],
                str(CLIENT_FILES[self.CLIENT]))

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        post_mock.assert_not_called()
        axi = self.toon.decode(out)["axi"]
        self.assertEqual(axi.get("verb"), "next")
        self.assertEqual(axi.get("decision"), "NEXT",
                         f"the fixture lane must resolve to NEXT, else the "
                         f"start template is never emitted; got {axi!r}")
        steps = axi.get("help") or []
        start = [s for s in steps if s.startswith(f"{PLAN_FILE_VERB} ")]
        self.assertTrue(
            start,
            f"the `next` envelope must carry the plan-file start call in "
            f"help[]; got {steps!r}")
        self.assertNotIn(
            f"{LEGACY_FLAG} ", start[0],
            f"the `next` envelope's start call must not hand an orchestrator "
            f"the comma-split form (AC8); got {start[0]!r}")
        self.assertGreaterEqual(
            len(_REPEATABLE_WITH_LABEL.findall(start[0])), 2,
            f"the `next` envelope's start call must hand back a REPEATED "
            f"{REPEATABLE_FLAG} (AC8); got {start[0]!r}")


if __name__ == "__main__":
    unittest.main()
