"""A line an answer offers runs as it stands, on all seven clients: a value
put for each `<…>`, and nothing else added.

The feature: an agent that follows `help[]` alone gets where it is going.

- A fresh project: from the home view of a folder with no `.env`, running
  each line as printed comes to a registered agent on a project of the
  board, with no `--help` and never the same answer twice. The home view's
  line carries all that `project-create` needs and writes the `.env`; a
  `project-create` that succeeded without writing it offers the same call
  with `--write-env`, before `register`.
- Every offered line names every option its verb needs, by the parser and by
  the board, with the ids the client knows filled in: `--agent` is the
  call's own, where the verb takes one; `plan-file` has its `--cycle-kind`.
- A command that is the orchestrator's, offered to an agent of another role,
  carries `--agent <orchestrator>` and says it is the orchestrator's; never
  the agent's own id.
- A tier (`unit`, `integration`, `module`, `e2e`, `bdd`) is offered only
  where the project declares a target for it.
- The gate a CR closes on: `cycle-done`'s gate names the cycle just done;
  a scoped gate refused for want of a `[gate.scope]` table offers the full
  gate with the call's own options but `--scope`; a passing gate offers its
  cycle's `cycle-done` while the cycle is active, and the CR's `cr-close`
  once it is done. A `cr-close` refused for want of a gate comes to its
  close by running each answer's first line, none twice.

No fake can prove it: whether a line runs as printed is the client's parser
and the board's own refusal, read in the state where the line is offered.
One scratch board serves every client; the seven run at once, each in
projects of its own. The walk (`test_every_command_is_found_from_the_answers_of_others`)
runs every line its answers name the same way; this module holds one
straight case of each.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_an_offered_line_runs_as_it_stands
"""

import shlex
import shutil
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from tests.client import client_fleet_envelope_census_helpers as census
from tests.client.command_walk import (
    AGENT,
    COMMIT,
    CR,
    CYCLE_ACTIVE_STEPS,
    ORCHESTRATOR,
    ORCHESTRATOR_PLACEHOLDER,
    PLAN_OPEN_STEPS,
    RELEASE,
    ClientWalk,
    NamedCommand,
    client_verbs,
    error_text,
    help_lines,
    named_commands,
)
from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.real_board import RealBoard
from tests.client.stand_in_dispatcher import write_junit

#: What a stack's own `test` needs to get as far as its run.
TEST_NEEDS = {"rust": ("--crate", "walk"), "eda": ("--tests", "walk_test")}

#: The tier verbs a project may or may not declare a target for.
TIERS = ("unit", "integration", "module", "e2e", "bdd")

#: How many answers a fresh project may take to come to a registered agent.
MAX_STEPS = 6

#: The agent that starts from a fresh project.
NEWCOMER = "fresh-orchestrator"


#: The clients that read no dependency graph: their gate asked to scope a
#: project that declares no `[gate.scope]` table is refused in the shared
#: words, whose last line is the full gate.
SCOPE_REFUSED_IN_SHARED_WORDS = ("python", "bun", "arduino", "eda")

#: How many answers a CR refused its close for want of a gate may take to
#: close: the refusal, the scoped gate refused, the full gate, the close.
MAX_CLOSE_STEPS = 4


def _option_of(words, flag):
    words = list(words)
    for i, word in enumerate(words):
        if word == flag and i + 1 < len(words):
            return words[i + 1]
        if word.startswith(f"{flag}="):
            return word.split("=", 1)[1]
    return None


def _agent_of(words):
    return _option_of(words, "--agent")


def _words(line):
    return shlex.split(str(line).partition(" — ")[0].strip())


class AnOfferedLineRunsAsItStandsTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.cleanups = []
        try:
            cls.board = RealBoard(bun, "offered-lines")
            cls.cleanups.append(cls.board.close)
            cls.fleet = ScratchFleet(cls.board.base)
            cls.cleanups.append(cls.fleet.close)
            fake_bin = census._build_fake_bin_dir()
            cls.cleanups.append(lambda: shutil.rmtree(fake_bin, ignore_errors=True))
            cls.walks = {}
            for stack in CLIENT_SCRIPTS:
                script = cls.fleet.script(stack)
                cls.walks[stack] = ClientWalk(stack, script, client_verbs(stack, script),
                                              cls.board, fake_bin)
                cls.cleanups.append(cls.walks[stack].close)
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        for cleanup in reversed(cls.cleanups):
            cleanup()
        cls.cleanups = []

    # -- helpers ----------------------------------------------------------------

    def each_client(self, job):
        """`job(stack, walk)` for every client at once; `{stack: its result}`."""
        with ThreadPoolExecutor(max_workers=len(self.walks)) as pool:
            futures = {stack: pool.submit(job, stack, walk) for stack, walk in self.walks.items()}
            return {stack: future.result() for stack, future in futures.items()}

    @staticmethod
    def fresh(walk, label):
        """A folder that declares the board and holds no `.env`."""
        ctx = walk.project(label)
        (Path(ctx["dir"]) / ".env").unlink()
        return ctx

    @staticmethod
    def state(walk, steps, label, agent=False):
        ctx = walk.project(label)
        for step in steps:
            step(walk, ctx)
        if agent:
            walk.setup(ctx, "register", "--agent", AGENT, "--role", "RED", "--cycle", ctx["cycle"])
        return ctx

    @staticmethod
    def call_in(walk, ctx, argv):
        code, axi, _seconds = walk.call(ctx, walk.with_project_dir(argv[0], list(argv), ctx)
                                        if argv and not argv[0].startswith("-") else list(argv))
        return code, axi

    @staticmethod
    def where(stack, argv, code, axi):
        return (f"{stack} `{' '.join(argv) or '(home view)'}` exit={code} ok={axi.get('ok')!r} "
                f"error={error_text(axi)[:300]!r} help={help_lines(axi)!r}")

    def lines_naming(self, walk, axi, verb):
        return [c for c in named_commands(help_lines(axi), walk.verbs) if c.verb == verb]

    def assert_ran(self, stack, ran):
        """`ran`, a line run as printed (`run_as_printed`), was accepted;
        its answer."""
        self.assertIsNotNone(ran, f"{stack}: no line was offered to run")
        assert ran is not None
        argv, code, axi = ran
        self.assertIs(axi.get("ok"), True, self.where(stack, argv, code, axi))
        return axi

    def run_as_printed(self, walk, ctx, command, identity):
        argv = walk.as_printed(command, ctx, identity)
        code, axi = walk.call(ctx, argv)[:2]
        return argv, code, axi

    # -- S1: a fresh project ------------------------------------------------------

    def test_a_fresh_project_comes_to_a_registered_agent_by_running_each_line_as_printed(self):
        def job(stack, walk):
            ctx = self.fresh(walk, "fresh")
            seen, trail = set(), []
            argv = []
            for _step in range(MAX_STEPS):
                code, axi = walk.call(ctx, argv)[:2]
                trail.append(self.where(stack, argv, code, axi))
                if argv[:1] == ["register"] and axi.get("ok") is True:
                    return ctx, axi, trail, None
                said = (str(axi.get("verb")), axi.get("ok"), tuple(help_lines(axi)),
                        error_text(axi))
                if said in seen:
                    return ctx, axi, trail, "the same answer twice"
                seen.add(said)
                commands = [c for c in named_commands(help_lines(axi), walk.verbs)
                            if "--help" not in c.words]
                if not commands:
                    return ctx, axi, trail, "no line but --help"
                argv = walk.as_printed(commands[0], ctx, NEWCOMER)
            return ctx, {}, trail, f"no registered agent in {MAX_STEPS} answers"

        for stack, (ctx, axi, trail, failed) in self.each_client(job).items():
            with self.subTest(client=stack):
                self.assertIsNone(failed, f"{failed}:\n" + "\n".join(trail))
                env = Path(ctx["dir"]) / ".env"
                self.assertTrue(env.is_file(), "\n".join(trail))
                key = (axi.get("context") or {}).get("projectKey")
                self.assertIn(f"CRUCIBLE_PROJECT_KEY={key}", env.read_text(encoding="utf-8"))
                agents = self.board.http(f"/api/v2/agents?project={key}").get("agents") or []
                self.assertIn(NEWCOMER, [a.get("agentId") for a in agents], "\n".join(trail))

    def test_a_project_create_that_wrote_no_env_offers_the_same_call_with_write_env_first(self):
        def job(stack, walk):
            ctx = self.fresh(walk, "no-write-env")
            argv = ["project-create", "--name", f"no-env {stack}", f"--token=no-env-{stack}",
                    "--agent", NEWCOMER, "--project-dir", ctx["dir"]]
            code, created = walk.call(ctx, argv)[:2]
            # Whether the first call wrote a `.env`, read before the offered
            # line runs and writes it.
            written_first = (Path(ctx["dir"]) / ".env").exists()
            ran = None
            again = [c for c in self.lines_naming(walk, created, "project-create")
                     if "--write-env" in c.words]
            if again:
                ran = self.run_as_printed(walk, ctx, again[0], NEWCOMER)
            return ctx, argv, code, created, again, ran, written_first

        for stack, (ctx, argv, code, created, again, ran,
                    written_first) in self.each_client(job).items():
            with self.subTest(client=stack):
                where = self.where(stack, argv, code, created)
                self.assertIs(created.get("ok"), True, where)
                self.assertFalse(written_first, f"no .env after the first call: {where}")
                verbs = [c.verb for c in named_commands(help_lines(created),
                                                        self.walks[stack].verbs)]
                self.assertEqual(len(again), 1, f"the same call with --write-env: {where}")
                words = list(again[0].words)
                for flag, value in (("--name", f"no-env {stack}"), ("--agent", NEWCOMER)):
                    self.assertIn(flag, words, where)
                    self.assertEqual(words[words.index(flag) + 1], value, where)
                if "register" in verbs:
                    self.assertLess(verbs.index("project-create"), verbs.index("register"), where)
                self.assert_ran(stack, ran)
                env_file = Path(ctx["dir"]) / ".env"
                self.assertTrue(env_file.exists(), f"a .env once the line ran: {where}")
                self.assertIn(f"CRUCIBLE_PROJECT_KEY={created.get('projectKey')}",
                              env_file.read_text(encoding="utf-8"))

    # -- S2: every option the verb needs ------------------------------------------

    def test_the_cycle_activate_a_plan_file_offers_runs_as_printed(self):
        def job(stack, walk):
            ctx = self.state(walk, PLAN_OPEN_STEPS[:3], "plan-filed")
            argv = ["plan-file", "--cr", CR, "--cycle", "a", "--cycle-kind", "red-green",
                    "--release", RELEASE, "--wave", "1", "--title", "offered",
                    "--agent", ORCHESTRATOR]
            code, filed = self.call_in(walk, ctx, argv)
            lines = self.lines_naming(walk, filed, "cycle-activate")
            ran = self.run_as_printed(walk, ctx, lines[0], ORCHESTRATOR) if lines else None
            return argv, code, filed, lines, ran

        for stack, (argv, code, filed, lines, ran) in self.each_client(job).items():
            with self.subTest(client=stack):
                where = self.where(stack, argv, code, filed)
                self.assertIs(filed.get("ok"), True, where)
                self.assertEqual(len(lines), 1, where)
                self.assertEqual(_agent_of(lines[0].words), ORCHESTRATOR,
                                 f"the call's own --agent: {where}")
                self.assert_ran(stack, ran)

    def test_the_plan_file_the_home_view_offers_an_orchestrator_names_its_cycle_kind(self):
        def job(stack, walk):
            ctx = self.state(walk, PLAN_OPEN_STEPS[:3], "cr-planned")
            argv = ["--agent", ORCHESTRATOR]
            code, home = self.call_in(walk, ctx, argv)
            lines = self.lines_naming(walk, home, "plan-file")
            ran = self.run_as_printed(walk, ctx, lines[0], ORCHESTRATOR) if lines else None
            return argv, code, home, lines, ran

        for stack, (argv, code, home, lines, ran) in self.each_client(job).items():
            with self.subTest(client=stack):
                where = self.where(stack, argv, code, home)
                self.assertEqual(len(lines), 1, where)
                self.assertIn("--cycle-kind", lines[0].words, where)
                self.assertEqual(_agent_of(lines[0].words), ORCHESTRATOR, where)
                self.assert_ran(stack, ran)

    def test_a_red_agents_run_offers_cycle_done_as_the_orchestrators_command(self):
        def job(stack, walk):
            ctx = self.state(walk, CYCLE_ACTIVE_STEPS, "red-run", agent=True)
            argv = ["test", "--agent", AGENT, *TEST_NEEDS.get(stack, ())]
            if stack == "eda":
                # eda's test needs KiCad: its run is a report a runner left.
                folder = write_junit(Path(ctx["dir"]) / "red-reports", [("red_passes", "pass")])
                argv = ["auto-ingest", "--agent", AGENT, "--reports", str(folder)]
            code, ran_test = self.call_in(walk, ctx, argv)
            lines = self.lines_naming(walk, ran_test, "cycle-done")
            ran = self.run_as_printed(walk, ctx, lines[0], AGENT) if lines else None
            return argv, code, ran_test, lines, ran

        for stack, (argv, code, ran_test, lines, ran) in self.each_client(job).items():
            with self.subTest(client=stack):
                where = self.where(stack, argv, code, ran_test)
                self.assertTrue(ran_test.get("events"), f"the run was filed: {where}")
                self.assertEqual(len(lines), 1, where)
                self.assertEqual(_agent_of(lines[0].words), ORCHESTRATOR_PLACEHOLDER,
                                 f"the orchestrator's, never {AGENT}'s: {where}")
                self.assertIn("orchestrator", lines[0].line.partition(" — ")[2].lower(), where)
                self.assert_ran(stack, ran)

    def test_a_tier_is_offered_after_a_run_and_a_check_only_where_its_target_is_declared(self):
        def job(stack, walk):
            ctx = self.state(walk, CYCLE_ACTIVE_STEPS, "tiers", agent=True)
            undeclared = []
            for tier in TIERS:
                if tier not in walk.verbs:
                    continue
                argv = walk.runnable(NamedCommand(tier, (tier,)), ctx, AGENT)
                _code, axi = walk.call(ctx, argv)[:2]
                if "target is declared" in error_text(axi):
                    undeclared.append(tier)
            answers = {}
            for argv in (["test", "--agent", AGENT, *TEST_NEEDS.get(stack, ())],
                         ["check", "--agent", AGENT]):
                answers[argv[0]] = (argv, *self.call_in(walk, ctx, argv))
            return undeclared, answers

        for stack, (undeclared, answers) in self.each_client(job).items():
            for verb, (argv, code, axi) in answers.items():
                with self.subTest(client=stack, after=verb):
                    self.assertGreater(len(undeclared), 0,
                                       f"{stack}: the scratch project declares every tier")
                    offered = [c.text() for c in named_commands(help_lines(axi),
                                                                self.walks[stack].verbs)
                               if c.verb in undeclared]
                    self.assertEqual(offered, [], f"undeclared {undeclared}: "
                                                  f"{self.where(stack, argv, code, axi)}")

    def test_a_python_projects_declared_unit_target_is_offered_after_a_run_and_runs_as_printed(self):
        walk = self.walks["python"]
        ctx = self.state(walk, CYCLE_ACTIVE_STEPS, "declared-unit", agent=True)
        root = Path(ctx["dir"])
        (root / "tests" / "unit").mkdir(parents=True, exist_ok=True)
        (root / "tests" / "unit" / "__init__.py").write_text("", encoding="utf-8")
        (root / "tests" / "unit" / "test_declared.py").write_text(
            "import unittest\n\n\nclass DeclaredTest(unittest.TestCase):\n"
            "    def test_passes(self):\n        self.assertTrue(True)\n", encoding="utf-8")
        with (root / "crucible.toml").open("a", encoding="utf-8") as toml:
            toml.write('\n[targets."unit"]\nframework = "unittest"\nstart_dir = "tests/unit"\n')
        argv = ["test", "--agent", AGENT]
        code, axi = self.call_in(walk, ctx, argv)
        where = self.where("python", argv, code, axi)
        lines = self.lines_naming(walk, axi, "unit")
        self.assertEqual(len(lines), 1, where)
        self.assertEqual(_agent_of(lines[0].words), AGENT, where)
        ran = self.run_as_printed(walk, ctx, lines[0], AGENT)
        self.assertTrue(self.assert_ran("python", ran).get("events"), ran)

    # -- the gate a CR closes on ----------------------------------------------------

    def test_a_scope_refusals_full_gate_carries_the_calls_options_but_scope(self):
        def job(stack, walk):
            if stack not in SCOPE_REFUSED_IN_SHARED_WORDS:
                return None
            ctx = self.state(walk, CYCLE_ACTIVE_STEPS, "scope-refused")
            argv = ["pre-merge-gate", "--scope", "--agent", ORCHESTRATOR,
                    "--cycle", ctx["cycle"], "--skip-check"]
            code, axi = self.call_in(walk, ctx, argv)
            return ctx, argv, code, axi, self.lines_naming(walk, axi, "pre-merge-gate")

        answered = {stack: found for stack, found in self.each_client(job).items() if found}
        self.assertEqual(sorted(answered), sorted(SCOPE_REFUSED_IN_SHARED_WORDS))
        for stack, (ctx, argv, code, axi, lines) in answered.items():
            with self.subTest(client=stack):
                where = self.where(stack, argv, code, axi)
                self.assertIs(axi.get("ok"), False, where)
                full = [c for c in lines if "--scope" not in c.words]
                self.assertEqual(len(full), 1, f"one full gate offered: {where}")
                words = list(full[0].words)
                self.assertEqual((_option_of(words, "--agent"), _option_of(words, "--cycle")),
                                 (ORCHESTRATOR, ctx["cycle"]), where)
                self.assertIn("--skip-check", words, where)

    def test_cycle_done_offers_the_gate_bound_to_the_cycle_it_has_done(self):
        def job(stack, walk):
            ctx = self.state(walk, CYCLE_ACTIVE_STEPS, "cycle-done-gate")
            argv = ["cycle-done", ctx["cycle"], "--agent", ORCHESTRATOR]
            code, done = self.call_in(walk, ctx, argv)
            return ctx, argv, code, done, self.lines_naming(walk, done, "pre-merge-gate")

        for stack, (ctx, argv, code, done, lines) in self.each_client(job).items():
            with self.subTest(client=stack):
                where = self.where(stack, argv, code, done)
                self.assertIs(done.get("ok"), True, where)
                self.assertEqual(len(lines), 1, where)
                words = list(lines[0].words)
                self.assertEqual((_option_of(words, "--agent"), _option_of(words, "--cycle")),
                                 (ORCHESTRATOR, ctx["cycle"]), where)

    def test_a_passing_gate_whose_cycle_is_active_offers_that_cycles_done_first(self):
        walk = self.walks["python"]
        ctx = self.state(walk, CYCLE_ACTIVE_STEPS, "gate-active")
        argv = ["pre-merge-gate", "--agent", ORCHESTRATOR, "--cycle", ctx["cycle"]]
        code, axi = self.call_in(walk, ctx, argv)
        where = self.where("python", argv, code, axi)
        self.assertIs(axi.get("ok"), True, where)
        commands = named_commands(help_lines(axi), walk.verbs)
        self.assertTrue(commands, where)
        self.assertEqual(list(commands[0].words),
                         ["cycle-done", ctx["cycle"], "--agent", ORCHESTRATOR], where)

    def test_a_cr_close_refused_for_want_of_a_gate_comes_to_its_close_by_each_first_line(self):
        walk = self.walks["python"]
        ctx = self.state(walk, CYCLE_ACTIVE_STEPS, "close-loop")
        walk.setup(ctx, "cycle-done", ctx["cycle"], "--agent", ORCHESTRATOR)
        argv = walk.with_project_dir(
            "cr-close", ["cr-close", "--commit", COMMIT, "--agent", ORCHESTRATOR], ctx)
        met, trail, closed = [], [], None
        for _step in range(MAX_CLOSE_STEPS):
            code, axi = walk.call(ctx, argv)[:2]
            trail.append(self.where("python", argv, code, axi))
            if argv[:1] == ["cr-close"] and axi.get("ok") is True:
                closed = axi
                break
            met.append(argv)
            commands = named_commands(help_lines(axi), walk.verbs)
            if not commands:
                break
            argv = walk.as_printed(commands[0], ctx, ORCHESTRATOR)
            self.assertNotIn(argv, met, "a line met twice:\n" + "\n".join(trail))
        why = "\n".join(trail)
        self.assertIsNotNone(closed, f"no close in {MAX_CLOSE_STEPS} answers:\n{why}")
        self.assertEqual(met[0][:1], ["cr-close"], f"the close was refused first:\n{why}")
        self.assertEqual((closed or {}).get("cr"), CR, why)


if __name__ == "__main__":
    unittest.main()
