"""Every client keeps a project's goals through one command, `goal`: it lists
them, reads one with its journal, registers or changes one, and withdraws
one, on a real board.

The feature: a goal's promise and what belongs under it are registered,
changed, withdrawn and read back through every client, each change journalled
with its author and time; the client refuses what it can know before sending,
and what the board refuses comes through in the board's words, with `resend`
true to what happened.

No fake can prove it: that the body each client sends is the one the board's
goals route takes, that each text arrives as the caller gave it (a leading
dash, UTF-8, 200 code points that are 400 UTF-16 units), that a write sent
again changes nothing, and that the board's refusals reach the envelope word
for word, are the board's own parsing, storage and words, which a scripted
board would only answer as the test told it to. What a lost answer leaves
stored is the real board's too.

- A project with no goals lists none and says so in `help`, never by an
  error; the listing is `goals[N]{id,promise,under,withdrawn}` and
  `undescribed[N]`; one goal reads whole with its journal, newest last.
- A registration, a change of `under` alone, the same registration again
  (`changed: false`), a withdrawal and a second registration read back from
  the board, each with the exact body the client sent.
- The texts go as given; a read needs no `--agent`.
- `--fields`, `--full` and `--format json` as the queue has them.
- Refused before sending, exit 2 and `resend: no`, nothing sent: a write
  without `--agent`, `--withdraw` beside a text, a text without `--id`.
- Refused by the board, exit 1 and `resend: no`, in the board's words: a text
  too long, of two lines or empty, an id too long, a first registration with
  no promise, a withdrawal of a goal never registered, a writer of another
  role, a goal nobody named.
- `resend` by the faults' double (`tests/client/resend_faults.py`): a board
  never reached, busy, a read unanswered (`yes`); a write refused (`no`); a
  write whose answer was lost (`check`), whose first help line is
  `goal --id <goal>`, the read that shows whether it was stored.
- An installed fleet takes the command from its own copy.

The board is `tests/client/real_board.py`'s, booted once for the module, with
a recording proxy in front of it; each test makes a project of its own per
client (`GoalsProject`), and each client runs as a subprocess from a scratch
copy of the fleet.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_every_client_keeps_a_projects_goals_on_a_real_board
"""

import os
import re
import shlex
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import would_resolve
from tests.client.goal_verb_harness import (
    GOAL_VERB,
    GoalsProject,
    as_json,
    goal_argv,
    goal_route,
    goals_route,
    offered_words,
    plain_line,
    stderr_lines,
)
from tests.client.project_create_harness import (
    CLIENT_SCRIPTS,
    ScratchFleet,
    closed_port_url,
)
from tests.client.real_board import RealBoard, RecordingProxy
from tests.client.resend_faults import (
    BUSY_BODY,
    CUT,
    DROP,
    FORWARD,
    FORWARD_DROP,
    NOT_JSON,
    REFUSAL_BODY,
    STATUS,
    FaultProxy,
    expected_resend,
    is_caller_session_read,
)
from tests.client.session_verbs_harness import (
    REFUSED_EXIT,
    USAGE_EXIT,
    SandboxedInstallMixin,
    drive,
    make_session_project,
    why,
)

ORCHESTRATOR = "goal-orchestrator"
REPORTER = "goal-reporter"

#: The default columns of the listing, in order.
COLUMNS = ("id", "promise", "under", "withdrawn")

#: Words that say a listing holds nothing.
SAYS_NONE = re.compile(r"\b(no|none|not any|nothing)\b", re.IGNORECASE)

class _Shared:
    """The module's one board, the recording proxy in front of it, and the
    scratch fleet that declares the proxy."""

    board: RealBoard
    proxy: RecordingProxy
    fleet: ScratchFleet


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        raise RuntimeError("bun is required to boot the real board")
    _Shared.board = RealBoard(bun, "goals-e2e")
    try:
        _Shared.proxy = RecordingProxy(_Shared.board.base)
        _Shared.fleet = ScratchFleet(_Shared.proxy.url)
    except BaseException:
        tearDownModule()
        raise


def tearDownModule():
    for name in ("fleet", "proxy", "board"):
        closing = getattr(_Shared, name, None)
        if closing is not None:
            closing.close()


def _row(goal):
    """A listed goal by its default columns."""
    return {column: goal.get(column) for column in COLUMNS}


class _GoalCase(unittest.TestCase):

    def setUp(self):
        super().setUp()
        self.board, self.proxy, self.fleet = _Shared.board, _Shared.proxy, _Shared.fleet

    def project(self, client, url=None):
        """A project of its own for `client`, its directory pointed at the
        recording proxy (or `url`)."""
        project = GoalsProject(self.board, f"goals {client} {self.id()}", ORCHESTRATOR,
                               url=url or self.proxy.url)
        self.addCleanup(project.close)
        return project

    def goal(self, client, project, *argv, **kwargs):
        return drive(self.fleet.script(client), GOAL_VERB, project.root, *argv, **kwargs)

    def sent(self, project, start):
        """The requests of `project` the proxy saw from `start` on, as
        `(method, path, body)`, the caller's session read left out."""
        return [(r["method"], r["path"], r["body"]) for r in self.proxy.since(start)
                if project.key in r["path"]
                and not is_caller_session_read(r["method"], r["path"])]

    def writes(self, project, start):
        return [r for r in self.sent(project, start) if r[0] != "GET"]

    def accepted(self, client, result, axi, context=""):
        where = f"{client} {context}: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, where)
        self.assertEqual(axi.get("verb"), GOAL_VERB, where)
        self.assertIs(axi.get("ok"), True, where)
        self.assertNotIn("error", axi, where)
        return where

    def written(self, client, project, *argv, changed=True, goal=None):
        """A write through `client` that must be accepted, changing the board
        or not; answers the one body it posted."""
        start = self.proxy.count()
        result, axi = self.goal(client, project, *argv)
        where = self.accepted(client, result, axi, " ".join(argv))
        self.assertIs(axi.get("changed"), changed, where)
        if goal is not None:
            self.assertIn(plain_line(goal, changed), stderr_lines(result), where)
        writes = self.writes(project, start)
        self.assertEqual([(m, p) for m, p, _b in writes], [("POST", goals_route(project.key))],
                         f"one POST to the goals route: {where}")
        return writes[0][2]


class AProjectsGoalsAreListedTest(_GoalCase):

    def test_a_project_with_no_goals_lists_none_and_says_so_in_help_not_by_an_error(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                start = self.proxy.count()
                result, axi = self.goal(client, project)
                where = self.accepted(client, result, axi, "goal")
                self.assertEqual(self.writes(project, start), [], f"a read writes nothing: {where}")
                self.assertEqual([p for m, p, _b in self.sent(project, start)],
                                 [goals_route(project.key)], f"one read: {where}")
                self.assertTrue(any("goal" in line.lower() and SAYS_NONE.search(line)
                                    for line in axi.get("help") or []),
                                f"its help says the project has none: {where}")

                result, read = self.goal(client, project, "--format", "json")
                where = f"{client} goal --format json: {why(result, read)}"
                self.assertEqual(result.returncode, 0, where)
                read = as_json(result)
                self.assertEqual((read.get("verb"), read.get("ok")), (GOAL_VERB, True), where)
                self.assertEqual(read.get("goals"), [], where)
                self.assertEqual(read.get("undescribed"), [], where)
                self.assertNotIn("resend", read, where)

    def test_the_listing_is_a_table_of_the_goals_in_order_and_the_goals_crs_name_undescribed(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.put_goal("speed", "A run answers before its caller looks away.")
                project.put_goal("at-a-glance", "The board reads in one look.",
                                 under="the Roadmap, the indices and the cards")
                project.plan("GL-1", goal="at-a-glance")
                project.plan("GL-2", goal="Night shift")
                project.plan("GL-3", goal="steady")
                project.plan("GL-4", goal="Night shift")
                project.plan("GL-5")

                result, axi = self.goal(client, project)
                where = self.accepted(client, result, axi, "goal")
                self.assertIn("goals[2]{id,promise,under,withdrawn}:", result.stdout, where)
                self.assertIn("undescribed[2]", result.stdout, where)

                result, _ = self.goal(client, project, "--format", "json")
                read = as_json(result)
                where = f"{client} goal --format json: {why(result, read)}"
                self.assertEqual([_row(g) for g in read.get("goals") or []], [
                    {"id": "speed", "promise": "A run answers before its caller looks away.",
                     "under": None, "withdrawn": None},
                    {"id": "at-a-glance", "promise": "The board reads in one look.",
                     "under": "the Roadmap, the indices and the cards", "withdrawn": None},
                ], where)
                self.assertEqual(read.get("undescribed"), ["Night shift", "steady"], where)

    def test_a_read_needs_no_agent_and_no_registration(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.put_goal("speed", "Fast enough to wait for.")
                start = self.proxy.count()
                result, axi = self.goal(client, project, "--id", "speed")
                where = self.accepted(client, result, axi, "goal --id speed")
                self.assertEqual(self.writes(project, start), [],
                                 f"no registration, no heartbeat: {where}")
                self.assertEqual([p for m, p, _b in self.sent(project, start)],
                                 [goal_route(project.key, "speed")], where)


class OneGoalIsReadWholeTest(_GoalCase):

    def test_one_goal_reads_whole_with_its_journal_newest_last_each_row_with_author_and_time(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.put_goal("speed", "First words.")
                self.written(client, project, *goal_argv("speed", promise="Second words.",
                                                         agent=ORCHESTRATOR))
                self.written(client, project, *goal_argv("speed", under="runs and gates",
                                                         agent=ORCHESTRATOR))
                result, axi = self.goal(client, project, "--id", "speed")
                self.accepted(client, result, axi, "goal --id speed")

                result, _ = self.goal(client, project, "--id", "speed", "--format", "json")
                read = as_json(result)
                where = f"{client} goal --id speed --format json: {why(result, read)}"
                self.assertEqual((read.get("verb"), read.get("ok")), (GOAL_VERB, True), where)
                goal = read.get("goal") or {}
                self.assertEqual({k: goal.get(k) for k in ("id", "promise", "under", "author")},
                                 {"id": "speed", "promise": "Second words.",
                                  "under": "runs and gates", "author": ORCHESTRATOR}, where)
                journal = read.get("journal") or []
                self.assertEqual([(r.get("promise"), r.get("under"), r.get("author"))
                                  for r in journal],
                                 [("First words.", None, ORCHESTRATOR),
                                  ("Second words.", None, ORCHESTRATOR),
                                  ("Second words.", "runs and gates", ORCHESTRATOR)], where)
                times = [r.get("at") for r in journal]
                self.assertTrue(all(isinstance(t, int) and t > 0 for t in times), where)
                self.assertEqual(times, sorted(times), f"newest last: {where}")
                self.assertEqual(read.get("journal"), project.goal("speed").get("journal"),
                                 f"the board's own journal: {where}")

    def test_a_goal_only_a_cr_names_reads_with_no_promise_and_an_empty_journal(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.plan("GL-1", goal="Night shift")
                result, _ = self.goal(client, project, "--id", "Night shift", "--format", "json")
                read = as_json(result)
                where = f"{client}: {why(result, read)}"
                self.assertEqual(result.returncode, 0, where)
                self.assertIs(read.get("ok"), True, where)
                self.assertEqual((read.get("goal") or {}).get("id"), "Night shift", where)
                self.assertIsNone((read.get("goal") or {}).get("promise"), where)
                self.assertEqual(read.get("journal"), [], where)

    def test_a_goal_neither_registered_nor_named_is_refused_in_the_boards_words(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                board = project.goal("nowhere")
                self.assertIs(board.get("ok"), False, f"fixture: {board!r}")
                result, axi = self.goal(client, project, "--id", "nowhere")
                where = f"{client}: {why(result, axi)}"
                self.assertEqual(result.returncode, REFUSED_EXIT, where)
                self.assertEqual(axi.get("verb"), GOAL_VERB, where)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(axi.get("error"), board["error"], where)
                self.assertEqual(axi.get("resend"), "no", where)


class AGoalIsRegisteredChangedAndWithdrawnTest(_GoalCase):

    def test_a_goal_registered_through_each_client_sends_its_body_and_reads_back_from_the_board(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                body = self.written(client, project, *goal_argv(
                    "at-a-glance", promise="The board reads in one look.",
                    under="the Roadmap and the indices", agent=ORCHESTRATOR), goal="at-a-glance")
                self.assertEqual(body, {"agentId": ORCHESTRATOR, "goal": "at-a-glance",
                                        "promise": "The board reads in one look.",
                                        "under": "the Roadmap and the indices"})
                goals = project.goals()["goals"]
                self.assertEqual([(g["id"], g.get("promise"), g.get("under"), g.get("author"))
                                  for g in goals],
                                 [("at-a-glance", "The board reads in one look.",
                                   "the Roadmap and the indices", ORCHESTRATOR)], client)

    def test_under_alone_changes_a_registered_goal_and_its_promise_stays(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.put_goal("speed", "Fast enough to wait for.", under="runs")
                body = self.written(client, project,
                                    *goal_argv("speed", under="runs and gates", agent=ORCHESTRATOR),
                                    goal="speed")
                self.assertEqual(body, {"agentId": ORCHESTRATOR, "goal": "speed",
                                        "under": "runs and gates"}, client)
                goal = project.goal("speed")["goal"]
                self.assertEqual((goal.get("promise"), goal.get("under")),
                                 ("Fast enough to wait for.", "runs and gates"), client)

    def test_a_registration_sent_again_as_it_stands_changes_nothing_and_says_so(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                argv = goal_argv("speed", promise="Fast enough.", under="runs", agent=ORCHESTRATOR)
                self.written(client, project, *argv, changed=True, goal="speed")
                self.written(client, project, *argv, changed=False, goal="speed")
                self.assertEqual(len(project.goal("speed")["journal"]), 1,
                                 f"{client}: nothing journalled the second time")

    def test_a_goal_withdrawn_stays_listed_as_withdrawn_and_registered_again_stands(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                self.written(client, project, *goal_argv("speed", promise="Fast enough.",
                                                         agent=ORCHESTRATOR))
                body = self.written(client, project,
                                    *goal_argv("speed", withdraw=True, agent=ORCHESTRATOR),
                                    goal="speed")
                self.assertEqual(body, {"agentId": ORCHESTRATOR, "goal": "speed",
                                        "withdraw": True}, client)
                result, _ = self.goal(client, project, "--format", "json")
                listed = as_json(result).get("goals") or []
                self.assertEqual([_row(g) for g in listed],
                                 [{"id": "speed", "promise": "Fast enough.", "under": None,
                                   "withdrawn": True}], f"{client}: {result.stdout[-800:]}")

                self.written(client, project, *goal_argv("speed", promise="Fast again.",
                                                         agent=ORCHESTRATOR))
                result, _ = self.goal(client, project, "--format", "json")
                listed = as_json(result).get("goals") or []
                self.assertEqual([(g.get("id"), g.get("promise")) for g in listed],
                                 [("speed", "Fast again.")], client)
                self.assertFalse(listed[0].get("withdrawn"), f"{client}: it stands again")
                self.assertEqual([r.get("withdrawn") for r in project.goal("speed")["journal"]],
                                 [None, True, None], client)

    def test_the_texts_go_as_given_a_leading_dash_and_utf8_included(self):
        texts = (
            ("-5% builds", "-5% of the builds wait on a lock, and no more",
             "--under reads as a flag, and is not one"),
            ("at a glance/Ⅱ", "Ŝandesh: “done” — 3 notes ✓ \u200fשלום\u200f 👩🏽‍💻",
             "<b>markup</b> & $HOME `kept` \\ as given"),
            ("emoji", "😀" * 200, "é" * 400),
        )
        for client in CLIENT_SCRIPTS:
            for goal, promise, under in texts:
                with self.subTest(client=client, goal=goal):
                    project = self.project(client)
                    body = self.written(client, project, *goal_argv(
                        goal, promise=promise, under=under, agent=ORCHESTRATOR))
                    self.assertEqual(body, {"agentId": ORCHESTRATOR, "goal": goal,
                                            "promise": promise, "under": under}, client)
                    held = project.goal(goal).get("goal") or {}
                    self.assertEqual((held.get("id"), held.get("promise"), held.get("under")),
                                     (goal, promise, under), client)
                    result, _ = self.goal(client, project, *goal_argv(goal), "--format", "json")
                    read = as_json(result).get("goal") or {}
                    self.assertEqual((read.get("promise"), read.get("under")), (promise, under),
                                     f"{client} reads it back: {result.stdout[-600:]!r}")


class TheReadsShapeAsTheQueuesDoTest(_GoalCase):

    def test_fields_adds_columns_full_adds_every_column_and_format_json_is_one_object(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.put_goal("speed", "Fast enough.", under="runs")

                result, _ = self.goal(client, project, "--format", "json")
                where = f"{client} goal --format json: {why(result, as_json(result))}"
                self.assertEqual(result.returncode, 0, where)
                plain = as_json(result).get("goals") or []
                self.assertEqual([_row(g) for g in plain],
                                 [{"id": "speed", "promise": "Fast enough.", "under": "runs",
                                   "withdrawn": None}], where)
                self.assertNotIn("author", plain[0], where)

                result, axi = self.goal(client, project, "--fields", "author")
                where = self.accepted(client, result, axi, "goal --fields author")
                self.assertIn("goals[1]{id,promise,under,withdrawn,author}:", result.stdout, where)

                result, _ = self.goal(client, project, "--fields", "author", "--format", "json")
                rows = as_json(result).get("goals") or []
                self.assertEqual([(g.get("id"), g.get("author")) for g in rows],
                                 [("speed", ORCHESTRATOR)], result.stdout[-800:])
                self.assertNotIn("at", rows[0], result.stdout[-800:])

                result, _ = self.goal(client, project, "--full", "--format", "json")
                rows = as_json(result).get("goals") or []
                where = f"{client} goal --full: {result.stdout[-800:]!r}"
                self.assertEqual([(g.get("id"), g.get("author")) for g in rows],
                                 [("speed", ORCHESTRATOR)], where)
                self.assertIsInstance(rows[0].get("at"), int, where)


class TheClientRefusesWhatItCanKnowTest(_GoalCase):

    #: `(case, argv, the flag its error names)`.
    CASES = (
        ("a promise without --agent", goal_argv("speed", promise="Fast."), "--agent"),
        ("under without --agent", goal_argv("speed", under="runs"), "--agent"),
        ("a withdrawal without --agent", goal_argv("speed", withdraw=True), "--agent"),
        ("--withdraw beside --promise",
         goal_argv("speed", promise="Fast.", withdraw=True, agent=ORCHESTRATOR), "--withdraw"),
        ("--withdraw beside --under",
         goal_argv("speed", under="runs", withdraw=True, agent=ORCHESTRATOR), "--withdraw"),
        ("a promise without --id", goal_argv(promise="Fast.", agent=ORCHESTRATOR), "--id"),
        ("under without --id", goal_argv(under="runs", agent=ORCHESTRATOR), "--id"),
        ("a withdrawal without --id", goal_argv(withdraw=True, agent=ORCHESTRATOR), "--id"),
    )

    def test_a_write_it_can_know_is_wrong_is_refused_with_exit_two_and_nothing_sent(self):
        for client in CLIENT_SCRIPTS:
            project = self.project(client)
            project.put_goal("speed", "Fast enough.")
            for label, argv, flag in self.CASES:
                with self.subTest(client=client, case=label):
                    start = self.proxy.count()
                    result, axi = self.goal(client, project, *argv)
                    where = f"{client} [{label}]: {why(result, axi)}"
                    self.assertEqual(result.returncode, USAGE_EXIT, where)
                    self.assertEqual(axi.get("verb"), GOAL_VERB, where)
                    self.assertIs(axi.get("ok"), False, where)
                    error = str(axi.get("error") or "")
                    self.assertIn(flag, error, f"its error names {flag}: {where}")
                    self.assertNotIn("invalid choice", error, f"the client takes `goal`: {where}")
                    self.assertEqual(axi.get("resend"), "no", where)
                    self.assertEqual(self.sent(project, start), [], f"nothing sent: {where}")
                    self.assertEqual(len(project.goal("speed")["journal"]), 1,
                                     f"the board is as it was: {where}")


class TheBoardsRefusalComesThroughInItsWordsTest(_GoalCase):

    CASES = (
        ("a promise of 201 code points", {"goal": "speed", "promise": "😀" * 201}),
        ("a promise of two lines", {"goal": "speed", "promise": "one line\nand another"}),
        ("an empty promise", {"goal": "speed", "promise": ""}),
        ("under of 401 code points", {"goal": "speed", "promise": "Fast.", "under": "é" * 401}),
        ("under of two lines", {"goal": "speed", "promise": "Fast.", "under": "a\r\nb"}),
        ("an id of 101 characters", {"goal": "g" * 101, "promise": "Fast."}),
        ("a first registration with no promise", {"goal": "speed", "under": "runs"}),
        ("a withdrawal of a goal never registered", {"goal": "speed", "withdraw": True}),
    )

    @staticmethod
    def argv_of(body, agent):
        return goal_argv(body["goal"], promise=body.get("promise"), under=body.get("under"),
                         withdraw=body.get("withdraw", False), agent=agent)

    def assert_refused_as_the_board_refuses(self, client, project, label, body, agent):
        board = self.board.http(goals_route(project.key), {"agentId": agent, **body})
        self.assertIs(board.get("ok"), False, f"fixture: the board refuses {label}: {board!r}")
        start = self.proxy.count()
        result, axi = self.goal(client, project, *self.argv_of(body, agent))
        where = f"{client} [{label}]: {why(result, axi)}"
        self.assertEqual(result.returncode, REFUSED_EXIT, where)
        self.assertEqual(axi.get("verb"), GOAL_VERB, where)
        self.assertIs(axi.get("ok"), False, where)
        self.assertEqual(axi.get("error"), board["error"], where)
        self.assertEqual(axi.get("resend"), "no", where)
        self.assertEqual(self.writes(project, start),
                         [("POST", goals_route(project.key), {"agentId": agent, **body})],
                         f"the texts went whole: {where}")
        for line in axi.get("help") or []:
            self.assertNotIn("/api/v2/", line, where)
        self.assertEqual(project.goals()["goals"], [], f"nothing stored: {where}")

    def test_a_text_the_board_refuses_comes_through_whole_in_its_words_with_exit_one(self):
        for client in CLIENT_SCRIPTS:
            project = self.project(client)
            for label, body in self.CASES:
                with self.subTest(client=client, case=label):
                    self.assert_refused_as_the_board_refuses(client, project, label, body,
                                                             ORCHESTRATOR)

    def test_a_write_by_an_agent_of_another_role_is_refused_in_the_boards_words(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.register(REPORTER, "report")
                self.assert_refused_as_the_board_refuses(
                    client, project, "a report agent's registration",
                    {"goal": "speed", "promise": "Fast."}, REPORTER)


class ARefusedGoalSaysWhetherToSendItAgainTest(_GoalCase):
    """`resend` by the faults' double: a `FaultProxy` in front of the real
    board does to every request of the goals routes what the case says, and
    forwards every other."""

    def setUp(self):
        super().setUp()
        self.action = FORWARD
        self.faults = FaultProxy(self.board.base, plan=self.plan)
        self.addCleanup(self.faults.close)

    def plan(self, _index, _method, path):
        return self.action if "/goals" in path else FORWARD

    def attempts(self, start):
        return [a for a in self.faults.attempts(start) if not is_caller_session_read(a[0], a[2])]

    def refused_with(self, client, project, action, argv, word):
        self.action = action
        start = self.faults.mark()
        result, axi = self.goal(client, project, *argv)
        attempts = self.attempts(start)
        where = f"{client} {argv} under {action!r}: {why(result, axi)} attempts={attempts!r}"
        self.assertEqual(result.returncode, REFUSED_EXIT, where)
        self.assertEqual(axi.get("verb"), GOAL_VERB, where)
        self.assertIs(axi.get("ok"), False, where)
        self.assertTrue(str(axi.get("error") or "").strip(), where)
        self.assertEqual(axi.get("resend"), word, where)
        self.assertEqual(expected_resend(attempts), word, f"the table agrees: {where}")
        self.action = FORWARD
        return axi, where

    def test_a_read_never_answered_or_busy_says_yes(self):
        cases = (("busy (503)", (STATUS, 503, BUSY_BODY)),
                 ("closed with no answer", DROP))
        for client in CLIENT_SCRIPTS:
            project = self.project(client, url=self.faults.url)
            project.put_goal("speed", "Fast enough.")
            for label, action in cases:
                for argv in ([], ["--id", "speed"]):
                    with self.subTest(client=client, case=label, argv=argv):
                        self.refused_with(client, project, action, argv, "yes")

    def test_a_board_never_reached_says_yes(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                root = make_session_project(closed_port_url(), "00000000-0000-7000-8000-0000000000aa")
                self.addCleanup(shutil.rmtree, root, True)
                for argv in ([], goal_argv("speed", promise="Fast.", agent=ORCHESTRATOR)):
                    result, axi = drive(self.fleet.script(client), GOAL_VERB, root, *argv)
                    where = f"{client} {argv}: {why(result, axi)}"
                    self.assertEqual(result.returncode, REFUSED_EXIT, where)
                    self.assertIs(axi.get("ok"), False, where)
                    self.assertEqual(axi.get("resend"), "yes", where)

    def test_a_write_busy_says_yes_and_a_write_refused_says_no(self):
        argv = goal_argv("speed", promise="Fast.", agent=ORCHESTRATOR)
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client, url=self.faults.url)
                self.refused_with(client, project, (STATUS, 503, BUSY_BODY), argv, "yes")
                self.refused_with(client, project, (STATUS, 409, REFUSAL_BODY), argv, "no")
                self.action = (STATUS, 409, REFUSAL_BODY)
                result, _ = self.goal(client, project, *argv, "--format", "json")
                self.action = FORWARD
                read = as_json(result)
                self.assertEqual((read.get("ok"), read.get("resend")), (False, "no"),
                                 f"{client} --format json carries it too: {result.stdout[-600:]!r}")
                self.assertEqual(project.goals()["goals"], [], client)

    def test_a_write_whose_answer_was_lost_says_check_and_first_names_the_read_that_shows_it(self):
        cases = (("stored, the answer lost", FORWARD_DROP, True),
                 ("the answer cut short", CUT, True),
                 ("an answer that is no JSON", NOT_JSON, False),
                 ("closed with no answer", DROP, False),
                 ("a 500", (STATUS, 500, {"ok": False, "error": "a scripted 500"}), False))
        for client in CLIENT_SCRIPTS:
            for label, action, stored in cases:
                with self.subTest(client=client, case=label):
                    project = self.project(client, url=self.faults.url)
                    argv = goal_argv("speed", promise="Fast enough.", agent=ORCHESTRATOR)
                    axi, where = self.refused_with(client, project, action, argv, "check")
                    lines = axi.get("help") or []
                    self.assertTrue(lines, where)
                    words = offered_words(lines[0]) or []
                    self.assertEqual(words, ["goal", "--id", "speed"], where)
                    held = project.goals()["goals"]
                    self.assertEqual([g["id"] for g in held], ["speed"] if stored else [], where)

                    result, read = self.goal(client, project, *words[1:])
                    shown = f"{client} `{shlex.join(words)}` as printed: {why(result, read)}"
                    if stored:
                        self.assertEqual(result.returncode, 0, shown)
                        self.assertIs(read.get("ok"), True, shown)
                    else:
                        self.assertEqual(result.returncode, REFUSED_EXIT, shown)
                        self.assertEqual(read.get("resend"), "no", shown)


class AnInstalledFleetKeepsAGoalTest(SandboxedInstallMixin, unittest.TestCase):

    def test_every_installed_client_registers_and_reads_a_goal_from_its_own_copy(self):
        self.install_once()
        for client, script_name in CLIENT_SCRIPTS.items():
            script = Path(self.installed_clients) / script_name
            self.assertTrue(os.path.isfile(script), f"fixture: {script} was installed")
            with self.subTest(client=client):
                project = GoalsProject(_Shared.board, f"installed goals {client}", ORCHESTRATOR)
                self.addCleanup(project.close)
                safe, reason = would_resolve(Path(self.installed_clients) / "_crucible_axi.py",
                                             project.root, _Shared.board.base)
                self.assertTrue(safe, f"fixture interlock: {reason}")
                helped = subprocess.run([sys.executable, str(script), GOAL_VERB, "--help"],
                                        cwd=self.root, capture_output=True, text=True,
                                        timeout=60, check=False)
                where = f"installed {client} goal --help: {helped.stdout[-1500:]!r} {helped.stderr[-800:]!r}"
                self.assertEqual(helped.returncode, 0, where)
                for flag in ("--id", "--promise", "--under", "--withdraw", "--agent",
                             "--fields", "--full", "--format"):
                    self.assertIn(flag, helped.stdout, where)

                result, axi = drive(script, GOAL_VERB, project.root,
                                    *goal_argv("speed", promise="Fast.", agent=ORCHESTRATOR))
                where = f"installed {client}: {why(result, axi)}"
                self.assertEqual(result.returncode, 0, where)
                self.assertIs(axi.get("changed"), True, where)
                self.assertEqual([(g["id"], g.get("promise")) for g in project.goals()["goals"]],
                                 [("speed", "Fast.")], where)
                result, axi = drive(script, GOAL_VERB, project.root, "--id", "speed")
                self.assertIs(axi.get("ok"), True, f"installed {client}: {why(result, axi)}")


if __name__ == "__main__":
    unittest.main()
