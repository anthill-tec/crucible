"""A failing `drc` is stored on a real board under the KiCad file it declares.

A project mapping `drc = "kicad"` declares one board and one schematic in
`[eda.kicad]`, both failing: `Arduino_Mega`'s `pcb drc` (8 error
`unconnected_items`, no error violation, exit 5) and its `sch erc` (4 error
`power_pin_not_driven` items on sheet `/`, exit 5). `drc --agent` files each
report as one `kicad` compile run whose `source` is the declared path, and
the board stores:

- the board's run with `errorCount` 8, each diagnostic's `file` the declared
  `.kicad_pcb` path;
- the schematic's run with `errorCount` 4, each diagnostic's `file` the
  declared `.kicad_sch` path.

Each stored run is read back through `GET /api/v2/events/<id>`, the id the
compile route answered. The client is the REAL `clients/eda-crucible.py`,
spawned as an OS subprocess on a scratch copy of `tests/fixtures/eda-project`,
against a REAL throwaway board (`tests/client/real_board.py`) behind a
recording proxy. kicad-cli is the STUB of `tests/client/kicad_cli_stub.py`,
replaying the committed kicad-cli 10.0.8 captures; the client's `PATH` holds
the stub's directory and links to the client's own tools only.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_drc_failure_is_stored_on_a_real_board
"""

import json
import os
import shutil
import unittest

from tests.client.eda_project_harness import EdaProject, diagnostics, envelope, scratch
from tests.client.kicad_cli_stub import (
    ARDUINO_PCB_DRC,
    ARDUINO_SCH_ERC,
    KicadCliStub,
    reported,
)
from tests.client.real_board import RealBoard

_MODULE = {}

VERB = "drc"
AGENT = "eda-drc-real-board-agent"
RUN_COMPILE = "/api/v2/runs/compile"
KICAD_FORMAT = "kicad"
PCB = "hardware-kicad/controller.kicad_pcb"
SCH = "hardware-kicad/controller.kicad_sch"
CLIENT_TOOLS = ("git",)


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: the reports are stored on a real board"
        return
    _MODULE["board"] = RealBoard(bun, "eda-drc-real-board", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


class AFailingDrcIsStoredUnderTheDeclaredPathTest(unittest.TestCase):
    """One drive of `drc --agent` over the failing board and schematic."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.project.declare_only_the_board()
        for rel in (PCB, SCH):
            cls.project.write(rel, "(kicad_pcb (version 20241229))\n")
        cls.project.declare('[eda.traits]\ndrc = "kicad"\n\n[eda.kicad]\n'
                            f"pcb = [{json.dumps(PCB)}]\nsch = [{json.dumps(SCH)}]\n")
        tools = scratch(cls, "eda-drc-real-board-tools-")
        client_bin = os.path.join(tools, "client-bin")
        os.makedirs(client_bin)
        for tool in CLIENT_TOOLS:
            found = shutil.which(tool)
            if found is not None:
                os.symlink(found, os.path.join(client_bin, tool))
        cls.kicad = KicadCliStub(os.path.join(tools, "kicad-bin"), {
            cls.project.path(PCB): reported(ARDUINO_PCB_DRC, 5, "Found 8 unconnected items\n"),
            cls.project.path(SCH): reported(ARDUINO_SCH_ERC, 5, "Found 4 violations\n"),
        })
        env = cls.project.env()
        env["PATH"] = os.pathsep.join([cls.kicad.dir, client_bin])
        registered = cls.project.drive("register", "--role", "report", agent=AGENT, env=env)
        if registered.returncode != 0:
            raise RuntimeError(f"register {AGENT}: {diagnostics(registered)}")
        mark = cls.board.proxy.count()
        cls.result = cls.project.drive(VERB, agent=AGENT, env=env)
        cls.records = cls.board.proxy.since(mark)

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    def the_stored_run(self, source):
        """The one compile run filed under `source`, as the board stores it."""
        where = diagnostics(self.result)
        filed = [r for r in self.records if r.get("method") == "POST"
                 and r.get("path") == RUN_COMPILE
                 and (r.get("body") or {}).get("source") == source]
        self.assertEqual(len(filed), 1, f"one compile run is filed under {source}; {where}")
        self.assertEqual(filed[0].get("status"), 200, f"the board took it; {filed[0]!r}")
        event_id = (filed[0].get("answer") or {}).get("event")
        self.assertTrue(event_id, f"the board answered with the stored event; {filed[0]!r}")
        return self.board.event(event_id)

    def assert_stored(self, source, errors):
        stored = self.the_stored_run(source)
        compile_record = stored.get("compile") or {}
        where = f"stored={stored!r}"
        self.assertEqual(compile_record.get("format"), KICAD_FORMAT, where)
        self.assertEqual(compile_record.get("errorCount"), errors, where)
        diagnostics_ = compile_record.get("diagnostics") or []
        self.assertEqual(len(diagnostics_), errors, where)
        self.assertEqual({d.get("file") for d in diagnostics_}, {source},
                         f"each diagnostic is filed under the declared path; {where}")
        self.assertEqual({d.get("level") for d in diagnostics_}, {"error"}, where)
        self.assertEqual(stored.get("agentId"), AGENT, where)

    def test_drc_fails(self):
        axi = envelope(self.result.stdout)
        self.assertIsNotNone(axi, diagnostics(self.result))
        self.assertIs((axi or {}).get("ok"), False, diagnostics(self.result))

    def test_the_board_is_stored_with_its_eight_unconnected_items_under_the_declared_pcb(self):
        self.assert_stored(PCB, 8)

    def test_the_schematic_is_stored_with_its_four_errors_under_the_declared_sch(self):
        self.assert_stored(SCH, 4)

    def test_exactly_the_two_failing_files_are_filed(self):
        filed = [r.get("body") or {} for r in self.records
                 if r.get("method") == "POST" and r.get("path") == RUN_COMPILE]
        self.assertEqual(sorted(str(b.get("source")) for b in filed), sorted([PCB, SCH]),
                         diagnostics(self.result))


if __name__ == "__main__":
    unittest.main()
