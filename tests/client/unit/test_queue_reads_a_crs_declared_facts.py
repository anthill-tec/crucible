"""`queue --fields` reads a CR's declared facts back, through every client.

- `--fields` offers `goal`, `corrects`, `correctedBy`, `acs`, `acsMet` and
  `lateSpecEdits`, each carrying the value the board's queue read holds.
- A fact the CR never declared reads as the other undeclared columns do
  (`release`, `points`): null, never 0 or "". A declared 0 reads 0.
- The queue's default columns do not change.

Every case drives a client's real `main()` in process over a scripted board
(tests/client/cr_declarations_drive_helpers.py), once per client, in both
the TOON and the JSON envelope.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_queue_reads_a_crs_declared_facts
"""

import unittest

from tests.client.cr_declarations_drive_helpers import (
    DECLARED_FACT_FIELDS,
    MERGED_MILESTONES_PATH,
    QUEUE_DEFAULT_COLUMNS,
    QUEUE_PATH,
    ClientDriveCase,
    ScriptedBoard,
    ids_in,
)

#: A CR declaring every fact, as the board's queue read publishes it.
DECLARED = {"cr": "Q-DECLARED", "wave": "1", "status": "PENDING", "seq": 1,
            "dependsOn": [], "release": "9.1.0", "points": 5,
            "title": "declares every fact", "goal": "G-faster-feedback",
            "corrects": ["Q-OLD", "Q-GHOST"], "correctedBy": ["Q-LATER"],
            "acs": 5, "acsMet": 4, "lateSpecEdits": 2}

#: A CR declaring none of them, with no release and no points either.
UNDECLARED = {"cr": "Q-UNDECLARED", "wave": "1", "status": "PENDING", "seq": 2,
              "dependsOn": [], "title": "declares nothing"}

#: A CR whose counts are all 0.
ZEROES = {"cr": "Q-ZEROES", "wave": "1", "status": "PENDING", "seq": 3,
          "dependsOn": [], "release": "9.1.0", "title": "counts of none",
          "acs": 0, "acsMet": 0, "lateSpecEdits": 0}

FORMATS = ((), ("--format", "json"))


def queue_board():
    return ScriptedBoard(gets={
        QUEUE_PATH: {"ok": True, "entries": [DECLARED, UNDECLARED, ZEROES]},
        MERGED_MILESTONES_PATH: {"ok": True, "milestones": []}})


class _QueueReadsDeclaredFacts(ClientDriveCase):

    def rows(self, extra):
        code, axi = self.drive(["queue", *extra], queue_board())
        context = self.why(code, axi)
        self.assertEqual(code, 0, context)
        self.assertIs(axi.get("ok"), True, context)
        rows = {row.get("cr"): row for row in axi.get("queue") or []}
        self.assertEqual(set(rows), {"Q-DECLARED", "Q-UNDECLARED", "Q-ZEROES"},
                         context)
        return rows, context

    def test_fields_reads_each_declared_fact(self):
        for fmt in FORMATS:
            with self.subTest(format=fmt or "toon"):
                rows, context = self.rows(
                    ["--fields", ",".join(DECLARED_FACT_FIELDS), *fmt])
                row = rows["Q-DECLARED"]
                self.assertEqual(row.get("goal"), "G-faster-feedback", context)
                self.assertEqual(sorted(ids_in(row.get("corrects"))),
                                 ["Q-GHOST", "Q-OLD"], context)
                self.assertEqual(ids_in(row.get("correctedBy")), ["Q-LATER"], context)
                self.assertEqual(
                    (row.get("acs"), row.get("acsMet"), row.get("lateSpecEdits")),
                    (5, 4, 2), context)

    def test_a_fact_never_declared_reads_as_the_other_undeclared_columns_and_zero_reads_zero(self):
        for fmt in FORMATS:
            with self.subTest(format=fmt or "toon"):
                rows, context = self.rows(
                    ["--fields", ",".join(("release", "points", *DECLARED_FACT_FIELDS)),
                     *fmt])
                self.assertEqual(rows["Q-DECLARED"].get("goal"), "G-faster-feedback",
                                 context)
                zeroes = rows["Q-ZEROES"]
                self.assertEqual(
                    (zeroes.get("acs"), zeroes.get("acsMet"),
                     zeroes.get("lateSpecEdits")), (0, 0, 0), context)
                undeclared = rows["Q-UNDECLARED"]
                self.assertIsNone(undeclared.get("release"), context)
                self.assertIsNone(undeclared.get("points"), context)
                for field in DECLARED_FACT_FIELDS:
                    self.assertIn(field, undeclared, f"{field} is a column; {context}")
                    self.assertIsNone(undeclared[field],
                                      f"undeclared {field} reads null; {context}")
                for field in ("goal", "corrects", "correctedBy"):
                    self.assertIsNone(zeroes[field],
                                      f"undeclared {field} reads null; {context}")

    def test_the_default_columns_do_not_change(self):
        for fmt in FORMATS:
            with self.subTest(format=fmt or "toon"):
                rows, context = self.rows(list(fmt))
                for cr, row in rows.items():
                    self.assertEqual(list(row), QUEUE_DEFAULT_COLUMNS,
                                     f"{cr}: {context}")


class PythonQueueReadsDeclaredFactsTest(_QueueReadsDeclaredFacts, unittest.TestCase):
    CLIENT = "python"


class BunQueueReadsDeclaredFactsTest(_QueueReadsDeclaredFacts, unittest.TestCase):
    CLIENT = "bun"


class RustQueueReadsDeclaredFactsTest(_QueueReadsDeclaredFacts, unittest.TestCase):
    CLIENT = "rust"


class MvnQueueReadsDeclaredFactsTest(_QueueReadsDeclaredFacts, unittest.TestCase):
    CLIENT = "mvn"


class ArduinoQueueReadsDeclaredFactsTest(_QueueReadsDeclaredFacts, unittest.TestCase):
    CLIENT = "arduino"


class GoQueueReadsDeclaredFactsTest(_QueueReadsDeclaredFacts, unittest.TestCase):
    CLIENT = "go"


class EdaQueueReadsDeclaredFactsTest(_QueueReadsDeclaredFacts, unittest.TestCase):
    CLIENT = "eda"


if __name__ == "__main__":
    unittest.main()
