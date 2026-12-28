"""The fixtures the `activity` suites share: how a client's read of the indices
is compared with the board's answer, and the board answers the unit suite
scripts.

Not a test module: it holds no `TestCase`.

THE CONTRACT the suites pin, on every client:

- `activity` is a read. It takes one scope, `--cr <cr>`, `--release <r>` with
  `--wave <w>`, or `--release <r>` alone, and `--by role|harness|provider|model`
  beside it, and sends exactly one `GET /api/v2/projects/<key>/analytics/
  activity` with the scope and the grouping as the query (`cr`, `release`,
  `wave`, `by`). It posts nothing, takes no `--agent`, and works whether a
  cycle is active or none is.
- Its envelope (`verb: activity`) carries the board's read under the board's
  own names: `scope`, `crs`, `merged`, `indices`, `spend`, and `by` and
  `groups` when a grouping was asked for, with every figure as the board gave
  it, in TOON by default and as one JSON object with `--format json`.
- A figure the board leaves out as unknown reads unknown (absent or null),
  never 0; a 0 the board gives reads 0. Each index keeps its `restsOn`, `of`
  and `leftOut`. Each cost keeps its `source`, `notional` and `usd`: the
  harness's reads `source: harness`, a notional one `notional: true`, a
  billed one `notional: false`, and one whose billing nobody said reads its
  `notional` as unknown, never as billed. The kinds are never added together.
- The per-CR lists (`crs`, `merged`, each index's `leftOut`, the rows of
  `pointsAgainstAcs`) are cut at the project's `roadmap_list_rows` unless
  `--full`, keeping the board's first rows, and `totalCount` states how many
  CRs the scope holds.
- A bad combination of `--cr`, `--release`, `--wave` and `--by`, or an empty
  one of them, is refused before anything is sent: exit 2, `ok: false`, an
  error naming the flag. What only the board can judge passes through with
  its error and its help, exit 1.
"""

import re
import urllib.parse
from pathlib import Path

#: The verb.
ACTIVITY_VERB = "activity"

#: The four groupings `--by` takes.
GROUPINGS = ("role", "harness", "provider", "model")

#: The board's names for the read, carried as they are.
READ_KEYS = ("scope", "crs", "merged", "indices", "spend")

#: The seven indices.
INDICES = ("acsDelivered", "firstPassYield", "repairRate", "spendPerAcceptedAc",
           "eventsPerCr", "pointsAgainstAcs", "workByGoal")

#: The figures the board leaves out when they are unknown. Where the board
#: leaves one out, the client's envelope reads it unknown (absent or null),
#: never a figure of its own.
OPTIONAL_FIGURES = ("met", "approved", "firstPass", "acceptedAcs", "tokensPerAc",
                    "tokens", "points", "acs", "notional")

#: The indices whose CRs left out are listed by id.
LISTED_LEFT_OUT = ("acsDelivered", "firstPassYield", "spendPerAcceptedAc")

#: The exit a usage refusal owes.
USAGE_EXIT = 2


def activity_path(project_key):
    """The route the read is sent to."""
    return f"/api/v2/projects/{project_key}/analytics/activity"


def split_request(path):
    """`(route, query)`: the path without its query, and the query parsed."""
    split = urllib.parse.urlsplit(path)
    return split.path, urllib.parse.parse_qs(split.query, keep_blank_values=True)


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def same_figures(test, given, carried, where):
    """Assert the client `carried` every figure the board `given`, at
    `where`: a dict's every key, a list item by item and in order, a number
    by value (`2.0` reads as `2`), a truth value as a truth value, a text as
    given. A figure the board left out as unknown is carried as unknown."""
    if isinstance(given, dict):
        test.assertIsInstance(carried, dict, f"{where}: an object; got {carried!r}")
        for key, value in given.items():
            if value is None:
                test.assertIsNone(carried.get(key),
                                  f"{where}.{key}: unknown stays unknown; got {carried!r}")
                continue
            test.assertIn(key, carried, f"{where}.{key}: carried; got {carried!r}")
            same_figures(test, value, carried[key], f"{where}.{key}")
        for key in OPTIONAL_FIGURES:
            if key not in given:
                test.assertIsNone(
                    carried.get(key),
                    f"{where}.{key}: the board left it out as unknown, so it reads "
                    f"unknown (absent or null), never a figure; got {carried!r}")
        return
    if isinstance(given, list):
        test.assertIsInstance(carried, list, f"{where}: a list; got {carried!r}")
        test.assertEqual(len(carried), len(given),
                         f"{where}: every item, none added; got {carried!r}, "
                         f"the board gave {given!r}")
        for at, (one, other) in enumerate(zip(given, carried, strict=True)):
            same_figures(test, one, other, f"{where}[{at}]")
        return
    if isinstance(given, bool):
        test.assertIs(carried, given, f"{where}: {given!r}; got {carried!r}")
        return
    if is_number(given):
        test.assertTrue(is_number(carried), f"{where}: the number {given!r}; got {carried!r}")
        test.assertEqual(carried, given, f"{where}: {given!r}; got {carried!r}")
        return
    test.assertEqual(carried, given, f"{where}: {given!r}; got {carried!r}")


def assert_unknown(test, holder, key, where):
    """`holder[key]` reads unknown: absent or null, never 0."""
    test.assertIsInstance(holder, dict, f"{where}: an object; got {holder!r}")
    test.assertIsNone(holder.get(key),
                      f"{where}.{key}: unknown reads unknown (absent or null), "
                      f"never 0 or a guess; got {holder!r}")


def assert_nought(test, holder, key, where):
    """`holder[key]` reads 0: present, a number, and nought."""
    test.assertIsInstance(holder, dict, f"{where}: an object; got {holder!r}")
    value = holder.get(key)
    test.assertTrue(is_number(value) and value == 0,
                    f"{where}.{key}: a nought reads 0, never unknown; got {holder!r}")


def lower_roadmap_list_rows(config_path, rows):
    """Declare `value = rows` in `[limits.roadmap_list_rows]` of a project's
    own `crucible.toml`, and prove it landed by reading the file back."""
    path = Path(config_path)
    text = path.read_text(encoding="utf-8")
    table = re.search(r"(?ms)^\[limits\.roadmap_list_rows\].*?(?=^\[|\Z)", text)
    if table is None:
        raise AssertionError(f"no [limits.roadmap_list_rows] in {path}")
    block = table.group(0)
    edited = re.sub(r"(?m)^(max\s*=\s*\d+)[ \t]*$", rf"\g<1>\nvalue = {rows}", block, count=1)
    if edited == block:
        raise AssertionError(f"no `max = …` line to declare the value after in {path}")
    path.write_text(text[:table.start()] + edited + text[table.end():], encoding="utf-8")
    landed = re.search(r"(?ms)^\[limits\.roadmap_list_rows\].*?(?=^\[|\Z)",
                       path.read_text(encoding="utf-8"))
    if landed is None or f"\nvalue = {rows}\n" not in landed.group(0):
        raise AssertionError(f"the edit did not land in {path}")


# ── the board's answers, as the unit suite scripts them ────────────────────

COST_BILLED = {"source": "board", "notional": False, "usd": 1.25}
COST_NOTIONAL = {"source": "board", "notional": True, "usd": 0.75}
COST_UNSAID = {"source": "board", "usd": 0.5}
COST_HARNESS = {"source": "harness", "notional": False, "usd": 0.42}

#: One sum per kind, in the board's order: billed, notional, unsaid, then the
#: harness's.
EVERY_KIND = [COST_BILLED, COST_NOTIONAL, COST_UNSAID, COST_HARNESS]


def _per(costs, by):
    return [{**cost, "usd": cost["usd"] / by} for cost in costs]


def _empty_sum():
    return {"sessions": 0, "costs": [], "unpriced": 0}


#: A wave of three CRs, two merged, with every kind of figure: each index
#: known, one 0 among them, every kind of cost, and a figure per accepted AC.
WAVE_READ = {
    "ok": True,
    "scope": {"release": "4.2.0", "wave": "7"},
    "crs": ["ACME-1", "ACME-2", "ACME-3"],
    "merged": ["ACME-1", "ACME-2"],
    "indices": {
        "acsDelivered": {"met": 9, "approved": 11, "restsOn": 1, "of": 2,
                         "leftOut": ["ACME-2"]},
        "firstPassYield": {"firstPass": 0, "restsOn": 2, "of": 2, "leftOut": []},
        "repairRate": {"repaired": 1, "restsOn": 3, "of": 3},
        "spendPerAcceptedAc": {
            "acceptedAcs": 9,
            "tokensPerAc": 120000 / 9,
            "costsPerAc": _per(EVERY_KIND, 9),
            "parts": {
                "build": {"tokensPerAc": 80000 / 9,
                          "costsPerAc": _per([COST_BILLED, COST_UNSAID], 9)},
                "check": {"tokensPerAc": 10000 / 9, "costsPerAc": _per([COST_NOTIONAL], 9)},
                "rework": {"tokensPerAc": 20000 / 9, "costsPerAc": _per([COST_HARNESS], 9)},
                "outside": {"tokensPerAc": 10000 / 9, "costsPerAc": []},
            },
            "costsPerPoint": _per(EVERY_KIND, 5),
            "restsOn": 1, "of": 2, "leftOut": ["ACME-2"],
        },
        "eventsPerCr": {"byType": {"dispatch": 4, "ruling": 1},
                        "perCr": {"dispatch": 4 / 3, "ruling": 1 / 3},
                        "restsOn": 3, "of": 3},
        "pointsAgainstAcs": {"rows": [{"cr": "ACME-1", "points": 5, "acs": 11},
                                      {"cr": "ACME-2", "points": 3},
                                      {"cr": "ACME-3"}],
                             "restsOn": 1, "of": 3},
        "workByGoal": {"byGoal": {"faster scrums": 2}, "noGoal": 1, "restsOn": 3, "of": 3},
    },
    "spend": {
        "sessions": 6, "tokens": 120000, "costs": EVERY_KIND, "unpriced": 1,
        "parts": {
            "build": {"sessions": 3, "tokens": 80000,
                      "costs": [COST_BILLED, COST_UNSAID], "unpriced": 0},
            "check": {"sessions": 1, "tokens": 10000, "costs": [COST_NOTIONAL], "unpriced": 0},
            "rework": {"sessions": 1, "tokens": 20000, "costs": [COST_HARNESS], "unpriced": 0},
            "outside": {"sessions": 1, "tokens": 10000, "costs": [], "unpriced": 1},
        },
    },
}

#: The groups of `WAVE_READ`'s spend by a field: one that named it, one that
#: never reported it (`key: null`, unknown), and one that reported the word
#: "unknown" -- two different groups.
GROUPS = [
    {"key": "acme-large", "sessions": 4, "tokens": 100000,
     "costs": [COST_BILLED, COST_NOTIONAL], "unpriced": 0,
     "tokensPerAc": 100000 / 9, "costsPerAc": _per([COST_BILLED, COST_NOTIONAL], 9)},
    {"key": None, "sessions": 1, "costs": [], "unpriced": 1, "costsPerAc": []},
    {"key": "unknown", "sessions": 1, "tokens": 20000,
     "costs": [COST_UNSAID, COST_HARNESS], "unpriced": 0,
     "tokensPerAc": 20000 / 9, "costsPerAc": _per([COST_UNSAID, COST_HARNESS], 9)},
]

#: One merged CR whose inputs are unknown or nought: its approved ACs were
#: never declared, its late edits were reported as none, none of its ACs was
#: accepted, no session reported a token, and nothing was spent.
UNKNOWN_READ = {
    "ok": True,
    "scope": {"cr": "ACME-9"},
    "crs": ["ACME-9"],
    "merged": ["ACME-9"],
    "indices": {
        "acsDelivered": {"restsOn": 0, "of": 1, "leftOut": ["ACME-9"]},
        "firstPassYield": {"firstPass": 0, "restsOn": 1, "of": 1, "leftOut": []},
        "repairRate": {"repaired": 0, "restsOn": 1, "of": 1},
        "spendPerAcceptedAc": {
            "acceptedAcs": 0, "costsPerAc": [],
            "parts": {part: {"costsPerAc": []}
                      for part in ("build", "check", "rework", "outside")},
            "costsPerPoint": [], "restsOn": 1, "of": 1, "leftOut": [],
        },
        "eventsPerCr": {"byType": {}, "perCr": {}, "restsOn": 1, "of": 1},
        "pointsAgainstAcs": {"rows": [{"cr": "ACME-9", "points": 0}], "restsOn": 0, "of": 1},
        "workByGoal": {"byGoal": {}, "noGoal": 1, "restsOn": 1, "of": 1},
    },
    "spend": {"sessions": 2, "costs": [], "unpriced": 2,
              "parts": {"build": {"sessions": 2, "costs": [], "unpriced": 2},
                        "check": _empty_sum(), "rework": _empty_sum(),
                        "outside": _empty_sum()}},
}

#: How many CRs the large release holds; more than the lowered list rows.
LARGE = 8

#: The list rows the large-release tests declare (the shipped `min` is 5).
LOWERED_LIST_ROWS = 5


def _large_read():
    crs = [f"ACME-{n}" for n in range(1, LARGE + 1)]
    merged = crs[:-1]
    left_out = merged[1:]
    return {
        "ok": True,
        "scope": {"release": "4.2.0"},
        "crs": crs,
        "merged": merged,
        "indices": {
            "acsDelivered": {"met": 4, "approved": 5, "restsOn": 1, "of": len(merged),
                             "leftOut": list(left_out)},
            "firstPassYield": {"firstPass": 1, "restsOn": 1, "of": len(merged),
                               "leftOut": list(left_out)},
            "repairRate": {"repaired": 2, "restsOn": LARGE, "of": LARGE},
            "spendPerAcceptedAc": {
                "acceptedAcs": 4, "tokensPerAc": 2500, "costsPerAc": _per([COST_BILLED], 4),
                "parts": {"build": {"tokensPerAc": 2500, "costsPerAc": _per([COST_BILLED], 4)},
                          "check": {"costsPerAc": []}, "rework": {"costsPerAc": []},
                          "outside": {"costsPerAc": []}},
                "costsPerPoint": _per([COST_BILLED], 2),
                "restsOn": 1, "of": len(merged), "leftOut": list(left_out),
            },
            "eventsPerCr": {"byType": {"dispatch": 8}, "perCr": {"dispatch": 1},
                            "restsOn": LARGE, "of": LARGE},
            "pointsAgainstAcs": {"rows": [{"cr": cr, "points": 2, "acs": 5} for cr in crs],
                                 "restsOn": LARGE, "of": LARGE},
            "workByGoal": {"byGoal": {"faster scrums": 3}, "noGoal": 5,
                           "restsOn": LARGE, "of": LARGE},
        },
        "spend": {"sessions": 1, "tokens": 10000, "costs": [COST_BILLED], "unpriced": 0,
                  "parts": {"build": {"sessions": 1, "tokens": 10000,
                                      "costs": [COST_BILLED], "unpriced": 0},
                            "check": _empty_sum(), "rework": _empty_sum(),
                            "outside": _empty_sum()}},
    }


LARGE_READ = _large_read()


def without_ok(read):
    """The board's read, its `ok` aside: what the envelope carries."""
    return {key: value for key, value in read.items() if key != "ok"}
