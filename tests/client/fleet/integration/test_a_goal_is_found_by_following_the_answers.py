"""An agent that follows `help[]` from the queue or from `cr-plan` reaches
`goal`, on all seven clients, and each line it is offered runs as printed.

The feature: a goal is found by following the answers alone.

- A `cr-plan` that declared a goal nobody registered offers
  `goal --id <that goal> --promise "<words>" --agent <caller>`; run as printed,
  a value put for `<words>`, it registers that goal.
- The queue's answer offers `goal` where any of its CRs names a goal; run as
  printed, it lists them.
- A listing with goals nobody registered offers the registering of its first.
- `goal`'s own answers lead back to `queue` or `cr-plan`.
- A refusal of a goal nobody registered offers its registering, the id as a
  shell word; run in a shell as printed, an id with a leading dash or a `$`
  is the goal registered, as it was written.
- One line more an answer, and only where a goal is named: a project without
  goals sees none of it.

No fake can prove it: what an answer offers depends on what the board holds
(a CR's goal, a goal registered or not), and whether a line runs as printed is
the real board's taking of it. The board is `tests/client/real_board.py`'s,
booted once for the module; each test makes a project of its own per client
(`GoalsProject`), and each client runs as a subprocess from a scratch copy of
the fleet.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_a_goal_is_found_by_following_the_answers
"""

import os
import shlex
import shutil
import subprocess
import sys
import unittest

from tests.client.goal_verb_harness import (
    AGENT_PLACEHOLDERS,
    GOAL_RELEASE,
    GOAL_VERB,
    GOAL_WAVE,
    OFFERED_WORDS,
    GoalsProject,
    as_printed,
    offered,
    offered_words,
    option,
)
from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet, decode_envelope
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import STRIPPED_ENV, drive, why

ORCHESTRATOR = "goal-walk-orchestrator"


class _Shared:
    board: RealBoard
    fleet: ScratchFleet


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        raise RuntimeError("bun is required to boot the real board")
    _Shared.board = RealBoard(bun, "goals-found")
    try:
        _Shared.fleet = ScratchFleet(_Shared.board.base)
    except BaseException:
        _Shared.board.close()
        raise


def tearDownModule():
    for name in ("fleet", "board"):
        closing = getattr(_Shared, name, None)
        if closing is not None:
            closing.close()


def _registering(words):
    return option(words, "--promise") is not None


class AGoalIsFoundByFollowingTheAnswersTest(unittest.TestCase):

    def project(self, client):
        project = GoalsProject(_Shared.board, f"goals found {client} {self.id()}", ORCHESTRATOR)
        self.addCleanup(project.close)
        return project

    def call(self, client, project, verb, *argv):
        return drive(_Shared.fleet.script(client), verb, project.root, *argv)

    def answered(self, client, project, verb, *argv):
        result, axi = self.call(client, project, verb, *argv)
        where = f"{client} {verb} {' '.join(argv)}: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, where)
        self.assertIs(axi.get("ok"), True, where)
        return axi, where

    def assert_takes_goal(self, client, project):
        """The client takes `goal`: a line it never offers is a choice, not
        a command it lacks."""
        helped = drive(_Shared.fleet.script(client), GOAL_VERB, project.root, "--help")[0]
        self.assertEqual(helped.returncode, 0,
                         f"{client} takes `goal`: {helped.stdout[-300:]!r} {helped.stderr[-600:]!r}")

    def cr_plan(self, client, project, cr, goal=None):
        argv = ["--cr", cr, "--release", GOAL_RELEASE, "--wave", GOAL_WAVE,
                "--title", f"{cr} title", "--agent", ORCHESTRATOR]
        if goal is not None:
            argv += ["--goal", goal]
        return self.answered(client, project, "cr-plan", *argv)

    def run_as_printed(self, client, project, words):
        filled = as_printed(words, ORCHESTRATOR)
        result, axi = self.call(client, project, filled[0], *filled[1:])
        where = f"{client} `{' '.join(filled)}` as printed: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, where)
        self.assertIs(axi.get("ok"), True, where)
        return axi, where

    def run_in_a_shell(self, client, project, line):
        """`line`, a help line naming `goal`, run by a POSIX shell as it is
        printed: only `<words>` and the `--agent` placeholder are given values,
        and the client and its project directory are put before its words."""
        command = line.split(" — ", 1)[0].strip().replace("<words>", OFFERED_WORDS)
        for placeholder in AGENT_PLACEHOLDERS:
            command = command.replace(f"--agent {placeholder}", f"--agent {ORCHESTRATOR}")
        verb, _, rest = command.partition(" ")
        script = shlex.quote(str(_Shared.fleet.script(client)))
        shell_line = (f"{shlex.quote(sys.executable)} {script} {verb} "
                      f"--project-dir {shlex.quote(str(project.root))} {rest}")
        env = {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}
        result = subprocess.run(["/bin/sh", "-c", shell_line], cwd=str(project.root.parent),
                                env=env, input="", capture_output=True, text=True,
                                timeout=120, check=False)
        axi = decode_envelope(result.stdout) or {}
        where = f"{client} `{command}` in a shell: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, where)
        self.assertIs(axi.get("ok"), True, where)
        return axi, where

    def test_a_refusal_of_a_goal_nobody_registered_offers_its_registering_which_a_shell_runs_as_printed(self):
        for client in CLIENT_SCRIPTS:
            for goal, argv in (("-nope", ["--id=-nope", "--withdraw", "--agent", ORCHESTRATOR]),
                               ("my goal$x", ["--id", "my goal$x"])):
                with self.subTest(client=client, goal=goal):
                    project = self.project(client)
                    result, axi = self.call(client, project, GOAL_VERB, *argv)
                    where = f"{client} {GOAL_VERB} {' '.join(argv)}: {why(result, axi)}"
                    self.assertIs(axi.get("ok"), False, where)
                    lines = [line for line in axi.get("help") or []
                             if (offered_words(line) or [""])[0] == GOAL_VERB and "--promise" in line]
                    self.assertEqual(len(lines), 1, f"one line registers the goal: {where}")

                    _, ran = self.run_in_a_shell(client, project, lines[0])
                    held = project.goal(goal).get("goal") or {}
                    self.assertEqual((held.get("id"), held.get("promise"), held.get("author")),
                                     (goal, OFFERED_WORDS, ORCHESTRATOR), ran)

    def test_a_cr_plan_naming_a_goal_nobody_registered_offers_its_registering_which_runs_as_printed(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                axi, where = self.cr_plan(client, project, "FOUND-1", goal="Night shift")
                lines = [w for w in offered(axi, GOAL_VERB) if _registering(w)]
                self.assertEqual(len(lines), 1, f"one line registers the goal: {where}")
                words = lines[0]
                self.assertEqual(option(words, "--id"), "Night shift", where)
                self.assertEqual(option(words, "--promise"), "<words>", where)
                self.assertEqual(option(words, "--agent"), ORCHESTRATOR,
                                 f"the caller's own id: {where}")

                self.run_as_printed(client, project, words)
                held = project.goal("Night shift").get("goal") or {}
                self.assertEqual((held.get("promise"), held.get("author")),
                                 (OFFERED_WORDS, ORCHESTRATOR), where)

    def test_a_cr_plan_naming_a_registered_goal_offers_no_registering_and_one_naming_none_no_goal(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                self.assert_takes_goal(client, project)
                project.put_goal("speed", "Fast enough.")
                axi, where = self.cr_plan(client, project, "FOUND-1", goal="speed")
                self.assertEqual([w for w in offered(axi, GOAL_VERB) if _registering(w)], [],
                                 where)

                bare = self.project(client)
                axi, where = self.cr_plan(client, bare, "FOUND-2")
                self.assertEqual(offered(axi, GOAL_VERB), [],
                                 f"a project without goals sees none of it: {where}")

    def test_the_queue_offers_goal_where_a_cr_names_one_and_the_line_runs_as_printed(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.plan("FOUND-1")
                project.plan("FOUND-2", goal="speed")
                axi, where = self.answered(client, project, "queue")
                self.assertEqual(offered(axi, GOAL_VERB), [[GOAL_VERB]], where)
                listing, where = self.run_as_printed(client, project, [GOAL_VERB])
                self.assertEqual(listing.get("verb"), GOAL_VERB, where)

    def test_the_queue_of_a_project_without_goals_offers_no_goal_line(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.plan("FOUND-1")
                self.assert_takes_goal(client, project)
                axi, where = self.answered(client, project, "queue")
                self.assertEqual(offered(axi, GOAL_VERB), [], where)

    def test_a_listing_with_goals_nobody_registered_offers_the_registering_of_its_first(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.plan("FOUND-1", goal="first-goal")
                project.plan("FOUND-2", goal="second-goal")
                axi, where = self.answered(client, project, GOAL_VERB)
                lines = [w for w in offered(axi, GOAL_VERB) if _registering(w)]
                self.assertEqual([option(w, "--id") for w in lines], ["first-goal"], where)
                self.assertEqual(option(lines[0], "--promise"), "<words>", where)
                self.assertIsNotNone(option(lines[0], "--agent"), where)

                self.run_as_printed(client, project, lines[0])
                self.assertEqual([g["id"] for g in project.goals()["goals"]], ["first-goal"],
                                 where)
                axi, where = self.answered(client, project, GOAL_VERB)
                lines = [w for w in offered(axi, GOAL_VERB) if _registering(w)]
                self.assertEqual([option(w, "--id") for w in lines], ["second-goal"], where)

    def test_goals_answers_lead_back_to_the_queue_or_cr_plan(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                project = self.project(client)
                project.plan("FOUND-1", goal="speed")
                for argv in ([], ["--id", "speed", "--promise", "Fast enough.",
                                  "--agent", ORCHESTRATOR], ["--id", "speed"]):
                    axi, where = self.answered(client, project, GOAL_VERB, *argv)
                    back = offered(axi, "queue") + offered(axi, "cr-plan")
                    self.assertTrue(back, f"a line leads back to queue or cr-plan: {where}")

    def test_a_goal_adds_one_line_to_the_answers_of_cr_plan_and_the_queue(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                named, bare = self.project(client), self.project(client)
                with_goal, where = self.cr_plan(client, named, "FOUND-1", goal="speed")
                without, _ = self.cr_plan(client, bare, "FOUND-1")
                more = len(with_goal.get("help") or []) - len(without.get("help") or [])
                self.assertEqual(more, 1, f"cr-plan: {more} lines more: {where}; "
                                 f"without a goal {without.get('help')!r}")

                with_goal, where = self.answered(client, named, "queue")
                without, _ = self.answered(client, bare, "queue")
                more = len(with_goal.get("help") or []) - len(without.get("help") or [])
                self.assertEqual(more, 1, f"queue: {more} lines more: {where}; "
                                 f"without a goal {without.get('help')!r}")


if __name__ == "__main__":
    unittest.main()
