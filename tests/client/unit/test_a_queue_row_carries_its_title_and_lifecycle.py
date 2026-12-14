"""CR-CRU-147 §S3 — `build_queue_rows` (clients/_crucible_axi.py) gives every
queue row its entry's `title` and a nullable `lifecycle` column: the dead
entry's lifecycle STATE string (`VOID`/`SUPERSEDED`), null for a live one
(Ruling 3: "queue rows use a null column, not an omitted key"). The existing
`cr`/`wave`/`status`/`planId` keep their values, and every row carries the
same key set, so the rows stay one TOON table.

PURE: `build_queue_rows` is called in process on hand-built entries; nothing
is spawned and nothing reaches a board. The `queue` verb end to end is
`tests/client/python/integration/test_queue_rows_carry_title_and_lifecycle.py`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_queue_row_carries_its_title_and_lifecycle
"""

import importlib.util
import unittest

from tests.client import client_script

AXI_MODULE_PATH = client_script("_crucible_axi.py")


def _load_module_by_path(path, module_name):
    spec = importlib.util.spec_from_file_location(module_name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BuildQueueRowsCarriesTitleAndLifecycleTest(unittest.TestCase):
    """§S3/Ruling 3 — `build_queue_rows` gains `title` and `lifecycle` on
    EVERY row: `title` is the entry's own title (null when absent, the same
    idiom `planId` already uses for "no plan"), `lifecycle` is the dead
    entry's lifecycle STATE string (`VOID`/`SUPERSEDED`), null for a live
    entry — never an invented state.

    Every assertion below reads `row["title"]`/`row["lifecycle"]` by
    subscript, deliberately NOT `.get()`, so a stub that forgot either key
    fails LOUDLY (`KeyError`) instead of silently reading None and passing
    the null-column assertions for the wrong reason."""

    def setUp(self):
        self.axi = _load_module_by_path(
            AXI_MODULE_PATH, "cr147_c2_build_queue_rows_pure")

    def _live_entry(self, cr="CR-LIVE-1", wave="2", status="PENDING",
                    plan_id=None, title="a live cr"):
        entry = {"cr": cr, "wave": wave, "status": status}  # type: dict
        if plan_id is not None:
            entry["planId"] = plan_id
        if title is not None:
            entry["title"] = title
        return entry

    def _dead_entry(self, cr, state, title="a dead cr", **extra_lifecycle):
        entry = self._live_entry(cr=cr, title=title)
        entry["lifecycle"] = {"state": state, **extra_lifecycle}
        return entry

    def test_row_carries_the_entrys_title_verbatim(self):
        entry = self._live_entry(title="fix the frobnicator")
        rows = self.axi.build_queue_rows([entry])

        self.assertEqual(
            rows[0]["title"], "fix the frobnicator",
            f"row must carry the entry's own title verbatim; got {rows[0]!r}")

    def test_row_title_is_null_when_the_entry_has_no_title(self):
        entry = self._live_entry(title=None)  # type: ignore[arg-type]
        self.assertNotIn("title", entry, "fixture bug: this entry must "
                                          "carry no title key at all")
        rows = self.axi.build_queue_rows([entry])

        self.assertIn(
            "title", rows[0],
            f"a title-less entry's row must still carry the `title` KEY "
            f"(a null COLUMN, per Ruling 3 — never an omitted key); got "
            f"{rows[0]!r}")
        self.assertIsNone(
            rows[0]["title"],
            f"a title-less entry's row must carry title=None; got "
            f"{rows[0]!r}")

    def test_row_lifecycle_is_the_state_string_for_a_void_entry(self):
        entry = self._dead_entry("CR-VOID-1", "VOID", reason="obsolete")
        rows = self.axi.build_queue_rows([entry])

        self.assertEqual(
            rows[0]["lifecycle"], "VOID",
            f"a VOID entry's row must carry lifecycle='VOID' exactly (the "
            f"STATE string, never the whole lifecycle object or its "
            f"reason); got {rows[0]!r}")

    def test_row_lifecycle_is_the_state_string_for_a_superseded_entry(self):
        entry = self._dead_entry("CR-SUP-1", "SUPERSEDED", by="CR-SUP-2")
        rows = self.axi.build_queue_rows([entry])

        self.assertEqual(
            rows[0]["lifecycle"], "SUPERSEDED",
            f"a SUPERSEDED entry's row must carry lifecycle='SUPERSEDED' "
            f"exactly — the successor ('by') must never fold into this "
            f"cell; got {rows[0]!r}")

    def test_row_lifecycle_is_exactly_none_for_a_live_entry_with_no_lifecycle_key(self):
        entry = self._live_entry()
        self.assertNotIn("lifecycle", entry, "fixture bug: this entry must "
                                              "carry no lifecycle key at all")
        rows = self.axi.build_queue_rows([entry])

        self.assertIn(
            "lifecycle", rows[0],
            f"a live entry's row must still carry the `lifecycle` KEY (a "
            f"null column, per Ruling 3); got {rows[0]!r}")
        self.assertIsNone(
            rows[0]["lifecycle"],
            f"a live entry (no `lifecycle` key at all) must produce "
            f"lifecycle=None on its row — never an invented state such as "
            f"'LIVE' or the derived status; got {rows[0]!r}")

    def test_existing_four_keys_keep_their_values(self):
        entry = self._dead_entry("CR-VOID-2", "VOID")
        entry["wave"] = "7"
        entry["status"] = "PENDING"
        entry.pop("planId", None)
        rows = self.axi.build_queue_rows([entry])
        row = rows[0]

        self.assertEqual(
            (row["cr"], row["wave"], row["status"], row["planId"]),
            ("CR-VOID-2", "7", "PENDING", None),
            f"cr, wave, status and planId keep their values, untouched by "
            f"the new columns; got {row!r}")

    def test_rows_stay_a_uniform_table_across_live_void_and_superseded_entries(self):
        entries = [
            self._live_entry(cr="CR-LIVE-2"),
            self._dead_entry("CR-VOID-3", "VOID"),
            self._dead_entry("CR-SUP-2", "SUPERSEDED", by="CR-SUP-3"),
        ]
        rows = self.axi.build_queue_rows(entries)

        self.assertEqual(len(rows), 3, f"expected exactly 3 rows, got "
                                       f"{rows!r}")
        key_sets = [frozenset(row.keys()) for row in rows]
        self.assertEqual(
            len(set(key_sets)), 1,
            f"every row must carry the IDENTICAL key set (a uniform TOON "
            f"table, CR-081) whether the entry is live, VOID or "
            f"SUPERSEDED; got {[sorted(ks) for ks in key_sets]!r}")

        by_cr = {row["cr"]: row["lifecycle"] for row in rows}
        self.assertEqual(
            by_cr,
            {"CR-LIVE-2": None, "CR-VOID-3": "VOID",
             "CR-SUP-2": "SUPERSEDED"},
            f"lifecycle must read null/VOID/SUPERSEDED per entry, never "
            f"mixed up across rows; got {by_cr!r}")


if __name__ == "__main__":
    unittest.main()
