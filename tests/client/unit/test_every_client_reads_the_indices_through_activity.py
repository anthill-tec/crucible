"""Every client reads the indices of a CR, a wave or a release through
`activity`, and the scope's spend by role, harness, provider or model.

- One scope at a time: `--cr <cr>`, `--release <r> --wave <w>`, or
  `--release <r>`, with `--by role|harness|provider|model` beside it. The read
  is one `GET …/analytics/activity` carrying them as `cr`, `release`, `wave`
  and `by`; nothing is posted, no `--agent` is needed, and a cycle active or
  none makes no difference.
- The envelope carries the board's read under its own names (`scope`, `crs`,
  `merged`, `indices`, `spend`, and `by` and `groups` with a grouping), every
  figure as the board gave it, in TOON and, with `--format json`, as one JSON
  object with the same figures.
- What the board leaves out as unknown reads unknown, never 0, and a 0 reads
  0. Each index keeps how many CRs it rests on, of how many, and which it left
  out. Costs of different kinds stay apart, each saying its kind.
- A large release is cut at the project's `roadmap_list_rows` unless
  `--full`, and `totalCount` says how many CRs the scope holds.
- A bad combination of the scope flags, or an empty one, is refused before
  anything is sent, naming the flag; what only the board can judge passes
  through with its error and help.

Each client's real `main()` runs in process with its `_request` seam replaced
by a scripted board that records every request; no socket is opened. The
contract and the board's answers are `tests/client/activity_read_harness.py`'s.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_every_client_reads_the_indices_through_activity
"""

import contextlib
import copy
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

from tests.client import load_client
from tests.client.activity_read_harness import (
    ACTIVITY_VERB,
    COST_BILLED,
    COST_HARNESS,
    COST_NOTIONAL,
    COST_UNSAID,
    GROUPINGS,
    GROUPS,
    INDICES,
    LARGE,
    LARGE_READ,
    LISTED_LEFT_OUT,
    LOWERED_LIST_ROWS,
    READ_KEYS,
    UNKNOWN_READ,
    USAGE_EXIT,
    WAVE_READ,
    activity_path,
    assert_nought,
    assert_unknown,
    lower_roadmap_list_rows,
    same_figures,
    split_request,
    without_ok,
)
from tests.client.client_fleet_envelope_census_helpers import install_project_limits
from tests.client.project_create_harness import CLIENT_SCRIPTS, decode_envelope

PROJECT_KEY = "activity-read-key"
ROUTE = activity_path(PROJECT_KEY)
OPEN_PLANS = f"/api/v2/projects/{PROJECT_KEY}/plans"

#: The environment the envelope's context reads, cleared for every drive.
ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE",
            "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_PROJECT_NAME", "CRUCIBLE_AGENT_ID",
            "AGENT_ID")

#: The board's 404 for a CR it does not hold, with a help of its own.
NOT_HELD = {
    "ok": False,
    "error": ('HTTP 404: {"ok":false,"error":"the queue holds no CR ACME-404",'
              '"help":["queue — lists every CR the board holds"]}'),
}

#: The board's 404 for a release no CR was planned into, with no help.
NO_RELEASE = {
    "ok": False,
    "error": ('HTTP 404: {"ok":false,"error":"no CR was ever planned into '
              'release 9.9.9"}'),
}

#: What the transport hands back when no board answers.
UNREACHABLE = {"ok": False, "error": "<urlopen error [Errno 111] Connection refused>"}


class ScriptedActivityBoard:
    """The activity route, scripted: it answers `read` with the scope the
    query asked for, records every request, and answers any other request
    404. An open plan with an active cycle is there to be read by a client
    that should not need it."""

    def __init__(self, read=None, answer=None):
        self.read = read
        self.answer = answer
        self.calls = []

    def request(self, method, path, payload=None, timeout=None):
        self.calls.append((method, path, copy.deepcopy(payload)))
        route, query = split_request(path)
        if method == "GET" and route == ROUTE:
            if self.answer is not None:
                return copy.deepcopy(self.answer)
            read = dict(copy.deepcopy(self.read or {}))
            if "cr" in query:
                read["scope"] = {"cr": query["cr"][0]}
            elif "wave" in query:
                read["scope"] = {"release": query["release"][0], "wave": query["wave"][0]}
            elif "release" in query:
                read["scope"] = {"release": query["release"][0]}
            if "by" in query:
                read["by"] = query["by"][0]
                read["groups"] = copy.deepcopy(GROUPS)
            return read
        if method == "GET" and route == OPEN_PLANS:
            return {"ok": True, "plans": [{"planId": 3, "cr": "ACME-1", "status": "open",
                                           "activeCycleId": 41}],
                    "lastClosedCr": None, "filed": 1}
        return {"ok": False, "error": f'HTTP 404: {{"ok":false,"error":"no route {path}"}}'}


class EveryClientReadsTheIndicesThroughActivityTest(unittest.TestCase):

    def setUp(self):
        super().setUp()
        self.tmpdir = tempfile.mkdtemp(prefix="activity-read-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        with open(os.path.join(self.tmpdir, ".env"), "w", encoding="utf-8") as handle:
            handle.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n"
                         "CRUCIBLE_PROJECT_NAME=activity-read-project\n")
        self.config = install_project_limits(self.tmpdir)
        self.modules = {}

    def module(self, client):
        if client not in self.modules:
            self.modules[client] = load_client(CLIENT_SCRIPTS[client])
        return self.modules[client]

    def drive(self, client, *argv, board=None, env=None):
        """`activity …` through `client`'s `main()`: `(exit, stdout, board)`."""
        board = board if board is not None else ScriptedActivityBoard(WAVE_READ)
        module = self.module(client)
        out, err = io.StringIO(), io.StringIO()
        code = 0
        full = ["client", ACTIVITY_VERB, *argv, "--project-dir", self.tmpdir]
        with mock.patch.object(module, "_request", board.request), \
                mock.patch.object(sys, "argv", full), \
                mock.patch.dict(os.environ), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            for key in ENV_KEYS:
                os.environ.pop(key, None)
            os.environ.update(env or {})
            try:
                module.main()
            except SystemExit as exc:
                code = exc.code if isinstance(exc.code, int) else (0 if exc.code is None else 1)
        self.last = (f"{client} activity {' '.join(argv)}: exit={code} "
                     f"stdout={out.getvalue()[-1500:]!r} stderr={err.getvalue()[-800:]!r}")
        return code, out.getvalue(), board

    def read_activity(self, client, *argv, board=None, env=None):
        """A read the board answers: `(envelope, board)`, the envelope TOON-
        decoded, or JSON-parsed with `--format json`, after exit 0 and one
        GET of the route, nothing else sent."""
        code, out, board = self.drive(client, *argv, board=board, env=env)
        if "json" in argv:
            try:
                axi = json.loads(out)
            except ValueError:
                self.fail(f"--format json writes one JSON object; {self.last}")
            self.assertNotIn("axi", axi, f"the JSON object is unwrapped; {self.last}")
        else:
            axi = decode_envelope(out) or {}
        self.assertEqual(code, 0, self.last)
        self.assertEqual(axi.get("verb"), ACTIVITY_VERB, self.last)
        self.assertIs(axi.get("ok"), True, self.last)
        self.assertEqual(len(board.calls), 1, f"exactly one request; sent {board.calls!r}; {self.last}")
        method, path, payload = board.calls[0]
        self.assertEqual((method, split_request(path)[0], payload), ("GET", ROUTE, None),
                         f"one GET of the activity route; sent {board.calls!r}")
        return axi, board

    def sent_query(self, board):
        return split_request(board.calls[0][1])[1]

    def assert_carries(self, axi, read, where):
        """The envelope carries every figure of the board's `read`."""
        for key in READ_KEYS:
            self.assertIn(key, axi, f"{where}: the envelope carries `{key}`; got {axi!r}")
        for key, value in without_ok(read).items():
            same_figures(self, value, axi.get(key), f"{where}: {key}")

    # ── the three scopes, and the four groupings ───────────────────────────

    def test_a_cr_scope_sends_the_cr_alone_and_carries_every_index(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                axi, board = self.read_activity(client, "--cr", "ACME-9")
                self.assertEqual(self.sent_query(board), {"cr": ["ACME-9"]}, self.last)
                expected = {**WAVE_READ, "scope": {"cr": "ACME-9"}}
                self.assert_carries(axi, expected, client)
                for index in INDICES:
                    self.assertIn(index, axi["indices"], f"{client}: the index {index}")
                self.assertIsNone(axi.get("groups"), f"{client}: no grouping asked; {axi!r}")

    def test_a_wave_scope_sends_the_release_and_the_wave(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                axi, board = self.read_activity(client, "--release", "4.2.0", "--wave", "7")
                self.assertEqual(self.sent_query(board), {"release": ["4.2.0"], "wave": ["7"]},
                                 self.last)
                self.assert_carries(axi, WAVE_READ, client)
                self.assertEqual(axi["scope"], {"release": "4.2.0", "wave": "7"}, self.last)

    def test_a_release_scope_sends_the_release_alone(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                axi, board = self.read_activity(client, "--release", "4.2.0")
                self.assertEqual(self.sent_query(board), {"release": ["4.2.0"]}, self.last)
                self.assert_carries(axi, {**WAVE_READ, "scope": {"release": "4.2.0"}}, client)

    def test_each_grouping_is_sent_as_by_and_its_groups_come_back_apart(self):
        for client in CLIENT_SCRIPTS:
            for grouping in GROUPINGS:
                with self.subTest(client=client, by=grouping):
                    axi, board = self.read_activity(
                        client, "--release", "4.2.0", "--wave", "7", "--by", grouping)
                    self.assertEqual(
                        self.sent_query(board),
                        {"release": ["4.2.0"], "wave": ["7"], "by": [grouping]}, self.last)
                    self.assertEqual(axi.get("by"), grouping, self.last)
                    same_figures(self, GROUPS, axi.get("groups"), f"{client} groups")
                    keys = [group.get("key") for group in axi["groups"]]
                    self.assertEqual(keys, ["acme-large", None, "unknown"],
                                     f"{client}: a field never reported is unknown (null), "
                                     f"apart from the word 'unknown'; {self.last}")

    # ── both formats, and what is unknown ──────────────────────────────────

    def test_json_and_toon_carry_the_same_figures(self):
        argv = ("--release", "4.2.0", "--wave", "7", "--by", "model")
        expected = {**WAVE_READ, "by": "model", "groups": GROUPS}
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                toon, _board = self.read_activity(client, *argv)
                as_json, _board = self.read_activity(client, *argv, "--format", "json")
                self.assert_carries(toon, expected, f"{client} toon")
                self.assert_carries(as_json, expected, f"{client} json")
                for key in (*READ_KEYS, "by", "groups"):
                    same_figures(self, as_json.get(key), toon.get(key),
                                 f"{client}: toon's {key} against json's")

    def test_an_unknown_figure_reads_unknown_and_a_nought_reads_nought(self):
        board = lambda: ScriptedActivityBoard(UNKNOWN_READ)  # noqa: E731
        for client in CLIENT_SCRIPTS:
            for fmt in ("toon", "json"):
                with self.subTest(client=client, format=fmt):
                    axi, _board = self.read_activity(client, "--cr", "ACME-9", "--format", fmt,
                                            board=board())
                    self.assert_carries(axi, UNKNOWN_READ, f"{client} {fmt}")
                    indices, where = axi["indices"], f"{client} {fmt}"
                    assert_unknown(self, indices["acsDelivered"], "met", where)
                    assert_unknown(self, indices["acsDelivered"], "approved", where)
                    assert_unknown(self, indices["spendPerAcceptedAc"], "tokensPerAc", where)
                    assert_unknown(self, axi["spend"], "tokens", where)
                    assert_unknown(self, indices["pointsAgainstAcs"]["rows"][0], "acs", where)
                    assert_nought(self, indices["firstPassYield"], "firstPass", where)
                    assert_nought(self, indices["repairRate"], "repaired", where)
                    assert_nought(self, indices["spendPerAcceptedAc"], "acceptedAcs", where)
                    assert_nought(self, indices["pointsAgainstAcs"]["rows"][0], "points", where)
                    self.assertEqual(indices["spendPerAcceptedAc"]["costsPerAc"], [],
                                     f"{where}: no AC accepted is no cost per AC; {axi!r}")
                    self.assertEqual(axi["spend"]["unpriced"], 2, where)

    def test_a_cost_per_ac_carries_how_many_of_its_sessions_are_unpriced(self):
        """The count of unpriced sessions under spend per accepted AC, under
        each of its parts and under each group's cost per AC is carried as the
        board gave it, a 0 as 0, in both formats."""
        answer = copy.deepcopy(WAVE_READ)
        per_ac = answer["indices"]["spendPerAcceptedAc"]
        per_ac["unpriced"] = 1
        for part, count in (("build", 0), ("check", 0), ("rework", 0), ("outside", 1)):
            per_ac["parts"][part]["unpriced"] = count
        answer["by"] = "role"
        answer["groups"] = [{**group, "perAcUnpriced": count}
                            for group, count in zip(copy.deepcopy(GROUPS), (0, 1, 0), strict=True)]
        for client in CLIENT_SCRIPTS:
            for fmt in ("toon", "json"):
                with self.subTest(client=client, format=fmt):
                    axi, _board = self.read_activity(
                        client, "--release", "4.2.0", "--wave", "7", "--by", "role",
                        "--format", fmt, board=ScriptedActivityBoard(answer=answer))
                    carried = axi["indices"]["spendPerAcceptedAc"]
                    where = f"{client} {fmt}"
                    self.assertEqual(carried.get("unpriced"), 1, f"{where}: {carried!r}")
                    self.assertEqual({part: (carried["parts"][part] or {}).get("unpriced")
                                      for part in ("build", "check", "rework", "outside")},
                                     {"build": 0, "check": 0, "rework": 0, "outside": 1}, where)
                    self.assertEqual([group.get("perAcUnpriced") for group in axi["groups"]],
                                     [0, 1, 0], where)

    def test_each_index_says_how_many_crs_it_rests_on(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                axi, _board = self.read_activity(client, "--release", "4.2.0", "--wave", "7")
                indices = axi["indices"]
                for index in INDICES:
                    given = WAVE_READ["indices"][index]
                    carried = indices.get(index) or {}
                    self.assertEqual((carried.get("restsOn"), carried.get("of")),
                                     (given["restsOn"], given["of"]),
                                     f"{client} {index}: rests on {given['restsOn']} of "
                                     f"{given['of']}; got {carried!r}")
                for index in LISTED_LEFT_OUT:
                    self.assertEqual(indices[index].get("leftOut"),
                                     WAVE_READ["indices"][index]["leftOut"],
                                     f"{client} {index}: the CRs left out, by id")

    def test_costs_of_different_kinds_stay_apart_and_each_says_its_kind(self):
        for client in CLIENT_SCRIPTS:
            for fmt in ("toon", "json"):
                with self.subTest(client=client, format=fmt):
                    axi, _board = self.read_activity(client, "--release", "4.2.0", "--wave", "7",
                                            "--by", "harness", "--format", fmt)
                    where = f"{client} {fmt}"
                    costs = axi["spend"]["costs"]
                    self.assertEqual(len(costs), 4,
                                     f"{where}: one sum per kind, never added; got {costs!r}")
                    billed, notional, unsaid, harness = costs
                    self.assertEqual((billed.get("source"), billed.get("notional"),
                                      billed.get("usd")),
                                     ("board", False, COST_BILLED["usd"]), where)
                    self.assertEqual((notional.get("source"), notional.get("notional"),
                                      notional.get("usd")),
                                     ("board", True, COST_NOTIONAL["usd"]), where)
                    self.assertEqual((unsaid.get("source"), unsaid.get("usd")),
                                     ("board", COST_UNSAID["usd"]), where)
                    self.assertIsNone(unsaid.get("notional"),
                                      f"{where}: a billing nobody said reads unknown, "
                                      f"neither billed nor notional; got {unsaid!r}")
                    self.assertEqual((harness.get("source"), harness.get("notional"),
                                      harness.get("usd")),
                                     ("harness", False, COST_HARNESS["usd"]), where)
                    same_figures(self, WAVE_READ["spend"]["parts"], axi["spend"]["parts"],
                                 f"{where} parts")
                    same_figures(self, WAVE_READ["indices"]["spendPerAcceptedAc"],
                                 axi["indices"]["spendPerAcceptedAc"], f"{where} per AC")
                    same_figures(self, GROUPS, axi["groups"], f"{where} groups")

    # ── a large release ────────────────────────────────────────────────────

    def test_a_large_release_is_cut_at_the_projects_list_rows_unless_full(self):
        lower_roadmap_list_rows(self.config, LOWERED_LIST_ROWS)
        cut = LOWERED_LIST_ROWS
        given = LARGE_READ["indices"]
        for client in CLIENT_SCRIPTS:
            for fmt in ("toon", "json"):
                with self.subTest(client=client, format=fmt, full=False):
                    axi, _board = self.read_activity(client, "--release", "4.2.0", "--format", fmt,
                                            board=ScriptedActivityBoard(LARGE_READ))
                    where = f"{client} {fmt}"
                    self.assertEqual(axi.get("crs"), LARGE_READ["crs"][:cut], where)
                    self.assertEqual(axi.get("merged"), LARGE_READ["merged"][:cut], where)
                    for index in LISTED_LEFT_OUT:
                        self.assertEqual(axi["indices"][index].get("leftOut"),
                                         given[index]["leftOut"][:cut], f"{where} {index}")
                    same_figures(self, given["pointsAgainstAcs"]["rows"][:cut],
                                 axi["indices"]["pointsAgainstAcs"].get("rows"),
                                 f"{where} pointsAgainstAcs rows")
                    self.assertEqual(axi.get("totalCount"), LARGE,
                                     f"{where}: totalCount states the scope's CRs; {axi!r}")
                    for index in INDICES:
                        for figure in ("restsOn", "of"):
                            self.assertEqual(axi["indices"][index].get(figure),
                                             given[index][figure], f"{where} {index}.{figure}")
                    self.assertEqual(axi["indices"]["acsDelivered"].get("met"), 4, where)
                    same_figures(self, LARGE_READ["spend"], axi.get("spend"), f"{where} spend")
                with self.subTest(client=client, format=fmt, full=True):
                    axi, _board = self.read_activity(client, "--release", "4.2.0", "--full",
                                            "--format", fmt,
                                            board=ScriptedActivityBoard(LARGE_READ))
                    self.assert_carries(axi, LARGE_READ, f"{client} {fmt} --full")
                    self.assertEqual(axi.get("totalCount"), LARGE, f"{client} {fmt} --full")

    def test_a_small_scope_is_whole_and_counts_its_crs(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                axi, _board = self.read_activity(client, "--release", "4.2.0", "--wave", "7")
                self.assertEqual(axi.get("crs"), WAVE_READ["crs"], self.last)
                self.assertEqual(axi.get("totalCount"), len(WAVE_READ["crs"]), self.last)

    # ── refusals ───────────────────────────────────────────────────────────

    #: Each refused call, and the flags its error names.
    REFUSALS = {
        "no scope": ((), ("--cr", "--release")),
        "a grouping and no scope": (("--by", "model"), ("--cr", "--release")),
        "a wave without its release": (("--wave", "7"), ("--release",)),
        "a cr beside a release": (("--cr", "ACME-1", "--release", "4.2.0"), ("--cr",)),
        "a cr beside a wave": (("--cr", "ACME-1", "--wave", "7"), ("--cr",)),
        "a cr beside a release and a wave": (
            ("--cr", "ACME-1", "--release", "4.2.0", "--wave", "7"), ("--cr",)),
        "a grouping none of the four": (("--cr", "ACME-1", "--by", "colour"), ("--by",)),
        "a grouping in another case": (("--cr", "ACME-1", "--by", "Model"), ("--by",)),
        "an empty cr": (("--cr", ""), ("--cr",)),
        "an empty release": (("--release", ""), ("--release",)),
        "an empty release beside a wave": (("--release", "", "--wave", "7"), ("--release",)),
        "an empty wave": (("--release", "4.2.0", "--wave", ""), ("--wave",)),
        "an empty grouping": (("--cr", "ACME-1", "--by", ""), ("--by",)),
    }

    def test_a_bad_combination_is_refused_before_anything_is_sent_naming_the_flag(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, case="a whole call first"):
                self.read_activity(client, "--cr", "ACME-1", "--by", "role")
            for case, (argv, named) in self.REFUSALS.items():
                with self.subTest(client=client, case=case):
                    code, out, board = self.drive(client, *argv)
                    axi = decode_envelope(out) or {}
                    self.assertEqual(code, USAGE_EXIT, self.last)
                    self.assertEqual(axi.get("verb"), ACTIVITY_VERB, self.last)
                    self.assertIs(axi.get("ok"), False, self.last)
                    for flag in named:
                        self.assertIn(flag, str(axi.get("error")),
                                      f"the refusal names {flag}; {self.last}")
                    self.assertEqual(board.calls, [], f"nothing sent; {self.last}")

    def test_what_only_the_board_can_judge_passes_through_with_its_error_and_help(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, case="a whole call first"):
                self.read_activity(client, "--cr", "ACME-1")
            with self.subTest(client=client, case="a CR the board does not hold"):
                code, out, board = self.drive(
                    client, "--cr", "ACME-404", board=ScriptedActivityBoard(answer=NOT_HELD))
                axi = decode_envelope(out) or {}
                self.assertEqual(code, 1, self.last)
                self.assertEqual(axi.get("verb"), ACTIVITY_VERB, self.last)
                self.assertIs(axi.get("ok"), False, self.last)
                self.assertIn("the queue holds no CR ACME-404", str(axi.get("error")), self.last)
                # arduino's verbs all take --agent, its common flag, and an
                # offered line names it.
                queue = "queue --agent <agentId>" if client == "arduino" else "queue"
                self.assertIn(f"{queue} — lists every CR the board holds",
                              [str(step) for step in axi.get("help") or []],
                              f"the board's own help reaches the envelope; {self.last}")
                self.assertEqual(len(board.calls), 1, self.last)
                self.assertEqual(self.sent_query(board), {"cr": ["ACME-404"]}, self.last)
            with self.subTest(client=client, case="a release no CR was planned into"):
                code, out, board = self.drive(
                    client, "--release", "9.9.9", board=ScriptedActivityBoard(answer=NO_RELEASE))
                axi = decode_envelope(out) or {}
                self.assertEqual(code, 1, self.last)
                self.assertIs(axi.get("ok"), False, self.last)
                self.assertIn("no CR was ever planned into release 9.9.9",
                              str(axi.get("error")), self.last)
                self.assertTrue(axi.get("help"), f"a refusal says what to do; {self.last}")
            with self.subTest(client=client, case="no board answers"):
                code, out, board = self.drive(
                    client, "--release", "4.2.0", board=ScriptedActivityBoard(answer=UNREACHABLE))
                axi = decode_envelope(out) or {}
                self.assertEqual(code, 1, self.last)
                self.assertEqual(axi.get("verb"), ACTIVITY_VERB, self.last)
                self.assertIs(axi.get("ok"), False, self.last)
                self.assertIn("Connection refused", str(axi.get("error")), self.last)
                self.assertTrue(axi.get("help"), f"a refusal says what to do; {self.last}")

    # ── a read ─────────────────────────────────────────────────────────────

    def test_the_read_needs_no_agent_and_works_with_a_cycle_active_or_none(self):
        active = {"CRUCIBLE_AGENT_ID": "acme-green-agent", "WORKFLOW_ROLE": "GREEN",
                  "WORKFLOW_CYCLE_ID": "41"}
        for client in CLIENT_SCRIPTS:
            for label, env in (("no cycle", {}), ("a cycle active", active)):
                with self.subTest(client=client, case=label):
                    axi, board = self.read_activity(client, "--release", "4.2.0", "--wave", "7", env=env)
                    self.assertEqual(self.sent_query(board), {"release": ["4.2.0"], "wave": ["7"]},
                                     f"no agent, no cycle in the query; {self.last}")
                    self.assert_carries(axi, WAVE_READ, f"{client} {label}")


if __name__ == "__main__":
    unittest.main()
