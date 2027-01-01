"""Every command of every client can be found from the answers of the others,
and no answer a client prints tells its caller to call a server address.

The feature: an agent learns what it can do next from each answer's `help[]`
alone. Starting from the home view (a client called with nothing) and
following the commands the answers name, it reaches every command the client
has. A command named is one the client takes, its ids filled in where the
answer holds them; no answer names a server address instead of a command;
help stays short.

No fake can prove it: what a client names depends on the state of the board
it reads (nothing filed, a plan open, a cycle active, a run filed, a gate, a
release under way), so the answers are a real board's, read through every
client in each of those states (`tests/client/command_walk.py`, which says how
the walk goes and what it costs). One scratch board serves every client; the
seven walks run at once, each in a project of its own per state.

- The walk reaches every command, on all seven clients; one more command,
  added to a client and named by no answer, fails it, naming the command and
  the client.
- `goal` is reached where a CR names a goal nobody registered, its
  registering line runs as printed, and no answer in a project without goals
  names it.
- Every command an answer names is one its client takes; a placeholder is
  never left where the answer holds the value.
- No `help[]` line and no `error` tells its caller to call a server address,
  in the walk's answers and in the session commands' answers, their
  refusals, `register`'s, the runs', the plans', the releases' and the
  gates', and in a project the board does not hold.
- A board that answered busy is never said to be checked for whether it
  runs; a run refused for want of its cycle names `--cycle` with the active
  cycle's id.
- No answer names more than two lines beyond what it names today, nor the
  command just called with the same arguments; every answer keeps the
  envelope's form.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_every_command_is_found_from_the_answers_of_others
"""

import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from tests.client import TEST_INSTALL_CLIENTS
from tests.client import client_fleet_envelope_census_helpers as census
from tests.client.command_walk import (
    CLIENT_SCRIPTS,
    COMMIT,
    CR,
    CYCLE_ACTIVE_STEPS,
    FRESH,
    GOAL_NAMED,
    HOME_VERB,
    ORCHESTRATOR,
    ORCHESTRATOR_PLACEHOLDER,
    ORCHESTRATORS_COMMANDS,
    REFUSED_WHATEVER_DECLARED,
    RELEASE,
    RELEASE_TARGET,
    REPORTS,
    STOOD_IN,
    WALK_GOAL,
    ClientWalk,
    WalkState,
    added_verb_environment,
    client_verbs,
    error_text,
    for_want_of_something,
    help_lines,
    missing_required,
    named_commands,
    probe_words,
    refused,
    refused_as_what_a_scratch_project_cannot_have,
    repeats_the_call,
    server_addresses,
    unfilled_held,
    unknown_flags,
    unreached_message,
)
from tests.client.project_create_harness import ScratchFleet
from tests.client.real_board import RealBoard, RecordingProxy
from tests.client.stand_in_dispatcher import answer_busy

#: The verbs whose caller acts as the orchestrator: its commands, its
#: records, and the plan quota its dispatcher reports.
ORCHESTRATORS_VERBS = ORCHESTRATORS_COMMANDS | {"orchestrator-event", "quota"}

#: The command a client is given after the walk was written: no answer names it.
ADDED_VERB = "widget-sweep"
ADDED_ON = "python"

#: A project key the scratch board does not hold.
UNKNOWN_PROJECT = "00000000-0000-7000-8000-00000000beef"

#: An agent that is registered to no cycle, and one that reports a session.
UNBOUND = "walk-probe-unbound"
REPORTER = "walk-probe"

QUOTA = ("quota", "--agent", ORCHESTRATOR, "--provider", "anthropic", "--plan", "max",
         "--window", "week", "--used-percent", "37.5", "--resets-at", "1798761600000")

#: The answers read besides the walk's, for what a client must never print:
#: `(label, setting-up steps, project key or None, commands)`. The session
#: commands and their refusals, `register`'s refusals, runs, plans,
#: releases and gates.
ADDRESS_PROBES = (
    ("nothing filed", (), None, (
        ("register", "--agent", "walk-probe-red", "--role", "RED"),
        ("session-state", "--agent", REPORTER, "--state", "working"),
        ("session-spend", "--agent", REPORTER, "--cost-usd", "0.1"),
        ("session-end", "--agent", REPORTER, "--end-state", "done"),
        ("session-state", "--session", "ses-walk-unknown", "--state", "working"),
        ("release-start", "--label", "0.0.0", "--commit", COMMIT, "--agent", ORCHESTRATOR),
        ("history", "--release", "0.0.0"),
        ("run", "evt-walk-unknown"),
        ("unregister", "--agent", "walk-never-registered"),
        ("gate-respond", "--action", "approve", "--agent", ORCHESTRATOR),
    )),
    ("a cycle active", CYCLE_ACTIVE_STEPS, None, (
        ("register", "--agent", "walk-probe-red", "--role", "RED"),
        ("session-start", "--agent", REPORTER, "--role", "RED"),
        ("session-state", "--agent", REPORTER, "--state", "working"),
        ("session-spend", "--agent", REPORTER, "--cost-usd", "0.1"),
        ("session-start", "--agent", REPORTER, "--role", "RED"),
        ("session-end", "--agent", REPORTER, "--end-state", "done"),
        ("session-end", "--agent", REPORTER, "--end-state", "done"),
        ("test", "--agent", UNBOUND),
        ("auto-ingest", "--agent", UNBOUND, "--reports", REPORTS),
        ("plan-file", "--cr", CR, "--cycle", "b", "--cycle-kind", "red-green",
         "--agent", ORCHESTRATOR),
        ("cycle-activate", "999999", "--agent", ORCHESTRATOR),
        ("cycle-done", "999999", "--agent", ORCHESTRATOR),
        ("release-propose", "--label", RELEASE, "--target", RELEASE_TARGET,
         "--agent", ORCHESTRATOR),
        ("release-remove", "--label", "0.0.0", "--agent", ORCHESTRATOR),
        ("gate-report", "--outcome", "failed", "--commit", COMMIT, "--agent", ORCHESTRATOR),
        ("cr-close", "--commit", COMMIT, "--agent", ORCHESTRATOR),
        ("orchestrator-event", "--agent", ORCHESTRATOR, "--type", "note", "--text", "walk"),
        QUOTA,
    )),
    ("a project the board does not hold", (), UNKNOWN_PROJECT, (
        (),
        ("register", "--agent", ORCHESTRATOR, "--role", "ORCHESTRATOR"),
        ("session-start", "--agent", REPORTER, "--role", "RED"),
        ("plan-file", "--cr", CR, "--cycle", "a", "--cycle-kind", "red-green",
         "--agent", ORCHESTRATOR),
    )),
)

#: The runs refused for want of their cycle, read in the cycle-active probe.
CYCLE_REFUSED_RUNS = (("test", "--agent", UNBOUND),
                      ("auto-ingest", "--agent", UNBOUND, "--reports", REPORTS))

#: What a stack's own `test` needs to get as far as the cycle check: rust's
#: requires a crate, eda's the tests it runs.
TEST_NEEDS = {"rust": ("--crate", "walk"), "eda": ("--tests", "walk_test")}


def cycle_refused_runs(stack):
    """`CYCLE_REFUSED_RUNS` as `stack`'s client is given them: its `test`
    with what it needs (`TEST_NEEDS`)."""
    return tuple((*words, *TEST_NEEDS.get(stack, ())) if words[0] == "test" else words
                 for words in CYCLE_REFUSED_RUNS)

#: The commands read from a board that answers every request busy.
BUSY_LABEL = "a busy board"
BUSY_PROBES = (
    (),
    ("register", "--agent", ORCHESTRATOR, "--role", "ORCHESTRATOR"),
    ("status",),
    ("next",),
    ("plan-file", "--cr", CR, "--cycle", "a", "--cycle-kind", "red-green",
     "--agent", ORCHESTRATOR),
    ("cycle-activate", "1", "--agent", ORCHESTRATOR),
    ("session-start", "--agent", REPORTER, "--role", "RED"),
    ("session-state", "--agent", REPORTER, "--state", "working"),
    ("release-propose", "--label", RELEASE, "--target", RELEASE_TARGET, "--agent", ORCHESTRATOR),
    ("gate-report", "--outcome", "passed", "--commit", COMMIT, "--agent", ORCHESTRATOR),
    ("auto-ingest", "--agent", REPORTER, "--reports", REPORTS),
)

#: What says to check whether the board runs: "is running", "is reachable", "is up".
_SAYS_CHECK_IT_RUNS = re.compile(r"(?i)\b(is|it's|be)\s+(running|reachable|up)\b")

#: The most help lines each command's answer names today, read through all
#: seven clients in every state the walk visits: an answer may name at most
#: two more.
TODAY_HELP_LINES = {
    "abort": 1, "activity": 3, "auto-ingest": 3, "bdd": 3, "check": 2,
    "checkpoint": 1, "clippy": 2, "compile": 2, "cr-close": 3, "cr-depends": 3,
    "cr-plan": 2, "cr-supersede": 3, "cr-void": 3, "cycle-activate": 2,
    "cycle-add": 1, "cycle-done": 2, "cycle-skip": 2, "docker-down": 1,
    "docker-e2e-gate": 3, "docker-up": 2, "drc": 2, "e2e": 4, "gate-report": 0,
    "gate-respond": 0, "gate-run": 0, "history": 1, "integration": 4,
    "landings": 1, "lint": 2, "milestone": 2, "module": 4, "next": 3,
    "orchestrator-event": 1, "plan-backfill": 0, "plan-file": 1, "plans": 2,
    "pre-merge-gate": 3, "project-create": 1, "project-meta": 1, "queue": 1,
    "quota": 1, "register": 2, "regression": 3, "regression-ingest": 3,
    "release-gate": 1, "release-notes": 1, "release-propose": 3,
    "release-remove": 1, "release-start": 1, "run": 1, "runs": 2, "scope": 2,
    "session-end": 2, "session-spend": 2, "session-start": 2,
    "session-state": 2, "smoke-test": 3, "status": 2, "stop": 1, "test": 3,
    "unit": 3, "unregister": 1, "wave-sequence": 2, "workspace-clippy": 2,
    "workspace-regression": 3,
}

#: The keys every answer's envelope carries.
ENVELOPE_KEYS = ("verb", "ok", "tier", "events", "context", "warnings")


_UNDECLARED = re.compile(r"no (\w+) target is declared")


def _agent_of(words):
    """The value a command's words give `--agent`, or None."""
    words = list(words)
    for i, word in enumerate(words):
        if word == "--agent" and i + 1 < len(words):
            return words[i + 1]
        if word.startswith("--agent="):
            return word.split("=", 1)[1]
    return None


def _probe_all(prober, proxy_url):
    """Every probe of one client: the address probes, then the busy ones."""
    runs: dict[tuple, tuple] = dict(zip(CYCLE_REFUSED_RUNS, cycle_refused_runs(prober.stack),
                                        strict=True))
    for label, steps, key, commands in ADDRESS_PROBES:
        prober.probe(label, tuple(runs.get(words, words) for words in commands),
                     steps=steps, project_key=key)
    prober.probe(BUSY_LABEL, BUSY_PROBES, board_url=proxy_url)
    return prober


#: Where every verb the walk called is called once more: a project whose
#: `.env` names a key the board does not hold, so the board refuses it.
UNHELD_LABEL = "every verb, in a project the board does not hold"


def _each_verb_in_an_unheld_project(refuser, walk):
    """Each verb `walk` called (not stood in for), once, as the walk ran it
    (its first accepted call, else its first), in a project of `refuser`'s
    the board does not hold."""
    ctx, _none = refuser.probe(UNHELD_LABEL, (), project_key=UNKNOWN_PROJECT)
    state = WalkState(UNHELD_LABEL, ORCHESTRATOR, ())
    calls = [a for a in walk.answers if a.called and a.argv and not a.stood_in]
    for verb in sorted({a.called[0] for a in calls}):
        mine = [a for a in calls if a.called[0] == verb]
        answer = next((a for a in mine if a.axi and not refused(a.axi)), mine[0])
        argv = list(answer.argv)
        if "--project-dir" in argv[:-1]:
            old = argv[argv.index("--project-dir") + 1]
            argv = [word.replace(old, ctx["dir"]) for word in argv]
        refuser.read(state, answer.identity, ctx, answer.called, argv, followed=False)
    return refuser


class EveryCommandIsFoundFromTheAnswersOfOthersTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "command-walk")
        cls.cleanups = [cls.board.close]
        try:
            cls._walk()
        except BaseException:
            cls._clean()
            raise

    @classmethod
    def _walk(cls):
        started = time.monotonic()
        cls.fleet = ScratchFleet(cls.board.base)
        cls.cleanups.append(cls.fleet.close)
        cls.busy = RecordingProxy(cls.board.base, intercept=answer_busy)
        cls.cleanups.append(cls.busy.close)
        fake_bin = census._build_fake_bin_dir()
        cls.cleanups.append(lambda: shutil.rmtree(fake_bin, ignore_errors=True))
        site = tempfile.mkdtemp(prefix="command-walk-added-verb-")
        cls.cleanups.append(lambda: shutil.rmtree(site, ignore_errors=True))
        cls.added_env = added_verb_environment(site, ADDED_VERB)

        cls.walks, cls.probers = {}, {}
        for stack in CLIENT_SCRIPTS:
            script = cls.fleet.script(stack)
            verbs = client_verbs(stack, script)
            cls.walks[stack] = ClientWalk(stack, script, verbs, cls.board, fake_bin,
                                          stood_in=STOOD_IN[stack], every_line=True)
            cls.probers[stack] = ClientWalk(stack, script, verbs, cls.board, fake_bin)
        script = cls.fleet.script(ADDED_ON)
        cls.added = ClientWalk(ADDED_ON, script,
                               client_verbs(ADDED_ON, script, added_verb=ADDED_VERB),
                               cls.board, fake_bin, extra_env=cls.added_env,
                               stood_in=STOOD_IN[ADDED_ON])
        everyone = [*cls.walks.values(), *cls.probers.values(), cls.added]
        cls.cleanups += [w.close for w in everyone]

        jobs = [w.run for w in [*cls.walks.values(), cls.added]]
        jobs += [lambda p=p: _probe_all(p, cls.busy.url) for p in cls.probers.values()]
        with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
            for future in [pool.submit(job) for job in jobs]:
                future.result()
        cls.seconds = time.monotonic() - started
        cls.refusers = {stack: ClientWalk(stack, walk.script, walk.verbs, cls.board, fake_bin)
                        for stack, walk in cls.walks.items()}
        cls.cleanups += [w.close for w in cls.refusers.values()]
        with ThreadPoolExecutor(max_workers=len(cls.refusers)) as pool:
            for future in [pool.submit(_each_verb_in_an_unheld_project, cls.refusers[stack], walk)
                           for stack, walk in cls.walks.items()]:
                future.result()
        refused = [r for w in [*cls.walks.values(), cls.added] for r in w.refused_setups]
        if refused:
            raise RuntimeError("fixture: a state could not be set up:\n" + "\n".join(refused))

    @classmethod
    def _clean(cls):
        for cleanup in reversed(cls.cleanups):
            cleanup()

    @classmethod
    def tearDownClass(cls):
        cls._clean()

    # -- the answers --------------------------------------------------------

    def answers(self, stack, busy=True):
        """Every answer read through `stack`'s client: the walk's and the
        probes' (the busy board's only when `busy`)."""
        read = self.walks[stack].answers + self.probers[stack].answers
        return [a for a in read if busy or a.state != BUSY_LABEL]

    def probe_answer(self, stack, label, words):
        words = probe_words(words, self.probers[stack].contexts[label])
        found = [a for a in self.probers[stack].answers
                 if a.state == label and a.called == tuple(words)]
        self.assertEqual(len(found), 1, f"{stack}: the probe `{' '.join(words)}` in [{label}]")
        return found[0]

    # -- AC1: the walk ------------------------------------------------------

    def test_every_command_of_every_client_is_reached_from_the_home_view(self):
        for stack, walk in self.walks.items():
            with self.subTest(client=stack):
                self.assertGreater(len(walk.verbs), 0, stack)
                self.assertEqual(walk.unreached(), [],
                                 f"{unreached_message(walk)} (walk {walk.seconds:.1f} s, "
                                 f"{len(walk.answers)} calls; all clients {self.seconds:.1f} s)")

    @staticmethod
    def meets_the_stand_in(walk, answer, verb, stand_in):
        """True when `answer`, a call of the stood-in `verb`, is refused in
        the stand-in's words, or for another reason that a line its help
        names for the same verb repairs: that line, run as printed after it
        in the same state, meets the stand-in's words."""
        if re.search(stand_in.refusal, error_text(answer.axi)):
            return True
        offered = {command.words for command in answer.named if command.verb == verb}
        later = walk.answers[walk.answers.index(answer) + 1:]
        return refused(answer.axi) and any(
            a.repair and a.state == answer.state and a.called in offered
            and re.search(stand_in.refusal, error_text(a.axi)) for a in later)

    def test_a_verb_stood_in_for_never_succeeds_in_the_walk_and_was_refused_first(self):
        self.assertEqual(set(STOOD_IN), set(CLIENT_SCRIPTS))
        for stack, walk in self.walks.items():
            for verb, stand_in in STOOD_IN[stack].items():
                with self.subTest(client=stack, verb=verb):
                    self.assertTrue(stand_in.reason, f"{stack} {verb}: no reason given")
                    self.assertIn(verb, walk.verbs, f"{stack} has no `{verb}`")
                    self.assertNotIn(verb, REFUSED_WHATEVER_DECLARED.get(stack, ()),
                                     f"{stack} refuses `{verb}` whatever the project "
                                     f"declares: its success is never stood in")
                    real = [a for a in walk.answers if a.called[:1] == (verb,)
                            and not a.stood_in]
                    self.assertTrue(real, f"{stack}: the walk never ran `{verb}`")
                    succeeded = [a.where() for a in real if not refused(a.axi)]
                    self.assertEqual(succeeded, [], f"{stack} `{verb}` succeeds in the "
                                     f"walk: it is not stood in for")
                    wrong = [a.where() for a in real
                             if not self.meets_the_stand_in(walk, a, verb, stand_in)]
                    self.assertEqual(wrong, [], f"{stack} `{verb}` is refused for "
                                     f"another reason than {stand_in.reason!r}")
                    stood = [i for i, a in enumerate(walk.answers) if a.stood_in
                             and a.called[:1] == (verb,)]
                    first = walk.answers.index(real[0])
                    self.assertTrue(stood and all(i > first for i in stood),
                                    f"{stack} `{verb}`: its success is read only "
                                    f"after its refusal")
                    self.assertTrue(all(walk.answers[i].axi.get("ok") is True
                                        for i in stood), f"{stack} `{verb}`")
            with self.subTest(client=stack):
                extra = sorted({a.called[0] for a in walk.answers if a.stood_in}
                               - set(STOOD_IN[stack]))
                self.assertEqual(extra, [], f"{stack}: stood in, but not on the list")

    def test_a_command_added_later_that_no_answer_names_fails_the_walk(self):
        script = self.fleet.script(ADDED_ON)
        taken = subprocess.run(
            [sys.executable, str(script), ADDED_VERB, "--help"],
            env={**os.environ, **self.added_env}, capture_output=True, text=True,
            timeout=60, stdin=subprocess.DEVNULL)
        self.assertEqual(taken.returncode, 0,
                         f"fixture: the client takes `{ADDED_VERB}`: {taken.stderr[-400:]}")
        self.assertIn(ADDED_VERB, self.added.verbs)
        self.assertNotIn(ADDED_VERB, self.walks[ADDED_ON].verbs)

        self.assertEqual(self.added.unreached(), [ADDED_VERB], unreached_message(self.added))
        message = unreached_message(self.added)
        self.assertTrue(message.startswith(f"{ADDED_ON}: "), message)
        self.assertIn(ADDED_VERB, message)

    # -- a goal, found only where one is named --------------------------------

    def test_goal_is_reached_where_a_cr_names_a_goal_and_its_registering_runs_as_printed(self):
        for stack, walk in self.walks.items():
            with self.subTest(client=stack):
                self.assertIn("goal", sorted(walk.verbs), f"{stack} takes `goal`")
                # The queue is followed again there because the home view,
                # followed there, names it: printed lines alone lead to `goal`.
                home = [a for a in walk.answers if a.state == GOAL_NAMED and a.followed
                        and not a.called]
                self.assertTrue(any(c.verb == "queue" for a in home for c in a.named),
                                f"{stack}: the home view in [{GOAL_NAMED}] names `queue`")
                self.assertIn((GOAL_NAMED, "queue"), walk.followed_again, stack)
                self.assertTrue(any(a.followed and a.called[:1] == ("queue",)
                                    and any(c.verb == "goal" for c in a.named)
                                    for a in walk.answers if a.state == GOAL_NAMED),
                                f"{stack}: the queue, followed in [{GOAL_NAMED}], names `goal`")
                naming = [a for a in walk.answers if a.state == GOAL_NAMED and not a.stood_in
                          and any(c.verb == "goal" for c in a.named)]
                self.assertTrue(naming, f"{stack}: an answer in [{GOAL_NAMED}] names `goal`")
                registering = [c for a in naming for c in a.named
                               if c.verb == "goal" and "--promise" in c.words
                               and WALK_GOAL in c.words]
                self.assertTrue(registering, f"{stack}: a line registers {WALK_GOAL}: "
                                + "\n".join(a.where() for a in naming))
                ran = [a for a in walk.answers
                       if a.state == GOAL_NAMED and a.called[:1] == ("goal",)]
                self.assertTrue(ran, f"{stack}: the walk ran `goal` in [{GOAL_NAMED}]")
                refused_goal = [a.where() for a in ran if a.axi.get("ok") is not True]
                self.assertEqual(refused_goal, [], f"{stack}: each `goal` line ran as printed")

    def test_a_project_without_goals_is_offered_no_goal_line(self):
        for stack, walk in self.walks.items():
            with self.subTest(client=stack):
                self.assertIn("goal", sorted(walk.verbs), f"{stack} takes `goal`")
                offered = [f"`{c.text()}` in {a.where()}" for a in walk.answers
                           if a.state != GOAL_NAMED for c in a.named if c.verb == "goal"]
                self.assertEqual(offered, [], "\n".join(offered))

    # -- a line runs as it stands -------------------------------------------

    def test_no_line_an_answer_names_is_refused_as_printed_for_want_of_something(self):
        # The walk puts a value for each `<…>` and the project's folder, and
        # nothing else, in the lines it follows and in every other line of
        # every shape the answers named (run once each, `tried`). A line the
        # parser refuses, or the client or the board refuses for want of an
        # option or a value the line could have named, fails; a refusal for
        # what the state holds (no such run, a CR not filed) is the state's.
        for stack, walk in self.walks.items():
            with self.subTest(client=stack):
                tried = [a for a in walk.answers if a.tried]
                self.assertGreater(len(tried), 0, f"{stack}: no other line was tried")
                wrong = [a.where() for a in walk.answers
                         if a.called and not a.stood_in and (
                             for_want_of_something(a) or a.exit is None)
                         and not refused_as_what_a_scratch_project_cannot_have(
                             a, walk.stood_in)]
                self.assertEqual(wrong, [], f"{len(wrong)} line(s) refused as printed for "
                                 f"want of an option or a value:\n" + "\n".join(wrong))

    def test_a_fresh_projects_home_view_brings_it_onto_the_board_and_registers_its_agent(self):
        for stack, walk in self.walks.items():
            with self.subTest(client=stack):
                fresh = [a for a in walk.answers if a.state == FRESH]
                home = [a for a in fresh if not a.called]
                self.assertEqual(len(home), 1, stack)
                self.assertIn("project-create", [c.verb for c in home[0].named],
                              home[0].where())
                created = [a for a in fresh if a.called[:1] == ("project-create",)
                           and not a.tried]
                self.assertTrue(created, f"{stack}: the walk never ran project-create")
                self.assertIs(created[0].axi.get("ok"), True, created[0].where())
                env = Path(walk.contexts[FRESH]["dir"]) / ".env"
                self.assertTrue(env.is_file(), f"{stack}: the home view's line wrote no .env: "
                                f"{created[0].where()}")
                self.assertIn(f"CRUCIBLE_PROJECT_KEY={created[0].axi.get('projectKey')}",
                              env.read_text(encoding="utf-8"))
                registered = [a for a in fresh if a.called[:1] == ("register",)
                              and a.axi.get("ok") is True]
                self.assertTrue(registered, f"{stack}: no register succeeded from a fresh "
                                f"project: {[a.where() for a in fresh]}")
                self.assertEqual(registered[0].axi.get("context", {}).get("projectKey"),
                                 created[0].axi.get("projectKey"), registered[0].where())

    def orchestrators_lines(self, stack, orchestrators_verb):
        """`[(answer, caller, command)]`: each orchestrator's command named in
        the answer to a caller that is not the walk's orchestrator, the call
        itself an orchestrator's verb (`orchestrators_verb`) or another."""
        verbs = self.walks[stack].verbs
        found = []
        for answer in self.answers(stack):
            caller = _agent_of(answer.argv)
            called_orchestrators = bool(answer.called) and answer.called[0] in ORCHESTRATORS_VERBS
            if caller is None or caller == ORCHESTRATOR or \
                    called_orchestrators != orchestrators_verb:
                continue
            found += [(answer, caller, command) for command in answer.named
                      if command.verb in ORCHESTRATORS_COMMANDS and command.verb in verbs
                      and "--help" not in command.words]
        return found

    def test_an_orchestrators_command_offered_to_an_agent_names_the_orchestrator(self):
        # Who calls an orchestrator's verb acts as the orchestrator: the
        # answers of the other verbs are the ones offered to an agent.
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                found = self.orchestrators_lines(stack, orchestrators_verb=False)
                wrong = []
                for answer, caller, command in found:
                    agent = _agent_of(command.words)
                    says = "orchestrator" in command.line.partition(" — ")[2].lower()
                    if agent != ORCHESTRATOR_PLACEHOLDER or not says:
                        wrong.append(f"`{command.line}` (--agent {agent!r}) to {caller}: "
                                     f"{answer.where()}")
                self.assertEqual(wrong, [], f"{len(wrong)} of {len(found)}:\n" + "\n".join(wrong))

    def test_an_orchestrators_verb_answers_with_its_callers_own_id(self):
        # The one rule beside it: an orchestrator's verb answers its caller,
        # whoever it is, with the caller's own id, and no further request.
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                found = self.orchestrators_lines(stack, orchestrators_verb=True)
                wrong = [f"`{command.line}` to {caller}: {answer.where()}"
                         for answer, caller, command in found
                         if _agent_of(command.words) != caller]
                self.assertGreater(len(found), 0, f"{stack}: an agent's orchestrator verb")
                self.assertEqual(wrong, [], f"{len(wrong)} of {len(found)}:\n" + "\n".join(wrong))

    def test_every_read_a_line_names_without_an_agent_answers_without_one_on_every_client(self):
        # The reads' lines carry no `--agent` (`READS`): each, run by the walk
        # as printed with no agent, is never refused for want of one.
        spec = importlib.util.spec_from_file_location(
            "walk_next_reads", TEST_INSTALL_CLIENTS / "_crucible_next.py")
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for stack, walk in self.walks.items():
            for verb in sorted(module.READS & set(walk.verbs)):
                with self.subTest(client=stack, verb=verb):
                    called = () if verb == HOME_VERB else (verb,)
                    runs = [a for a in walk.answers if a.called[:1] == called
                            and not any(w.split("=", 1)[0] == "--agent" for w in a.argv)]
                    self.assertTrue(runs, f"{stack}: the walk ran `{verb}` with no --agent")
                    wrong = [a.where() for a in runs if for_want_of_something(a)]
                    self.assertEqual(wrong, [], f"{stack} `{verb}` needs --agent:\n"
                                     + "\n".join(wrong))

    def test_a_tier_is_offered_only_where_the_project_declares_its_target(self):
        # The tiers the scratch projects declare no target for, by the
        # refusals the walk met; no accepted answer but `scope`'s offers one.
        for stack, walk in self.walks.items():
            with self.subTest(client=stack):
                undeclared = {m.group(1) for a in walk.answers if refused(a.axi)
                              for m in [_UNDECLARED.search(error_text(a.axi))] if m}
                wrong = [f"`{c.line}` in {a.where()}" for a in self.answers(stack)
                         if a.axi.get("ok") is True and not a.stood_in
                         and a.called[:1] != ("scope",)
                         for c in a.named if c.verb in undeclared]
                self.assertEqual(wrong, [], f"{stack}: undeclared {sorted(undeclared)}:\n"
                                 + "\n".join(wrong))

    def test_every_command_an_answer_names_is_one_its_client_takes(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                verbs = self.walks[stack].verbs
                wrong = []
                for answer in self.answers(stack):
                    for command in answer.named:
                        unknown = unknown_flags(command, verbs)
                        missing = missing_required(command, verbs)
                        if unknown or missing:
                            wrong.append(f"`{command.text()}` (unknown {unknown}, "
                                         f"missing {missing}) in {answer.where()}")
                self.assertEqual(wrong, [], "\n".join(wrong))

    def test_an_answer_fills_in_the_ids_it_holds(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                verbs = self.walks[stack].verbs
                left = []
                for answer in self.answers(stack):
                    for command in answer.named:
                        unfilled = unfilled_held(command, verbs, answer.axi)
                        if unfilled:
                            left.append(f"`{command.text()}` leaves {unfilled} in {answer.where()}")
                self.assertEqual(left, [], "\n".join(left))

    # -- AC4: no address ----------------------------------------------------

    def test_no_help_line_or_error_tells_its_caller_to_call_a_server_address(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                found = []
                for answer in self.answers(stack):
                    for text in [*help_lines(answer.axi), error_text(answer.axi)]:
                        addresses = server_addresses(text)
                        if addresses:
                            found.append(f"{addresses} in {text!r}: {answer.where()}")
                self.assertEqual(found, [], "\n".join(found))

    def test_the_session_commands_and_their_refusals_answer_with_commands(self):
        for stack in CLIENT_SCRIPTS:
            verbs = self.walks[stack].verbs
            session_answers = [a for a in self.probers[stack].answers
                               if a.state != BUSY_LABEL and a.called
                               and a.called[0].startswith("session-")]
            probed = [words for _label, _steps, _key, commands in ADDRESS_PROBES
                      for words in commands if words and words[0].startswith("session-")]
            self.assertEqual([a.called for a in session_answers], probed,
                             f"{stack}: every session probe was read")
            for n, answer in enumerate(session_answers):
                with self.subTest(client=stack, state=answer.state, n=n,
                                  command=" ".join(answer.called)):
                    lines = help_lines(answer.axi)
                    self.assertTrue(lines, answer.where())
                    self.assertEqual(
                        [line for line in lines if server_addresses(line)], [],
                        answer.where())
                    self.assertTrue(named_commands(lines, verbs), answer.where())

    # -- the two hints that mislead ----------------------------------------

    def test_a_busy_board_is_never_said_to_be_checked_for_whether_it_runs(self):
        for stack in CLIENT_SCRIPTS:
            for words in BUSY_PROBES:
                with self.subTest(client=stack, command=" ".join(words) or "(home view)"):
                    answer = self.probe_answer(stack, BUSY_LABEL, words)
                    self.assertTrue(answer.axi, answer.where())
                    said = [line for line in help_lines(answer.axi)
                            if _SAYS_CHECK_IT_RUNS.search(line)]
                    self.assertEqual(said, [], answer.where())
                    told = error_text(answer.axi) + " ".join(
                        str(w.get("detail")) for w in answer.axi.get("warnings") or []
                        if isinstance(w, dict))
                    self.assertIn("busy", told, f"the board's own words reach the caller: "
                                                f"{answer.where()}")

    def test_a_run_refused_for_want_of_its_cycle_names_the_active_cycle(self):
        for stack in CLIENT_SCRIPTS:
            verbs = self.walks[stack].verbs
            for words in cycle_refused_runs(stack):
                with self.subTest(client=stack, command=" ".join(words)):
                    answer = self.probe_answer(stack, "a cycle active", words)
                    cycle = self.probers[stack].contexts["a cycle active"]["cycle"]
                    where = answer.where()
                    self.assertEqual(answer.exit, 1, where)
                    self.assertIs(answer.axi.get("ok"), False, where)
                    self.assertIn(f"({cycle})", error_text(answer.axi), where)
                    lines = help_lines(answer.axi)
                    self.assertTrue(any(re.search(rf"--cycle {cycle}\b", line) for line in lines),
                                    f"a help line names --cycle {cycle}: {where}")
                    placeholders = [line for line in lines
                                    if re.search(r"--cycle <[^<>]+>", line)]
                    self.assertEqual(placeholders, [], where)
                    for command in named_commands(lines, verbs):
                        if command.verb == "register":
                            self.assertIn("--cycle", command.words, where)
                            self.assertEqual(
                                command.words[command.words.index("--cycle") + 1], cycle, where)
                            self.assertIn(UNBOUND, command.words, where)

    # -- help stays short, and the envelope keeps its form ------------------

    def test_no_answer_names_more_than_two_lines_beyond_what_it_names_today(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                long = []
                for answer in self.answers(stack, busy=False):
                    verb = answer.axi.get("verb")
                    if verb not in TODAY_HELP_LINES:
                        continue
                    count = len(help_lines(answer.axi))
                    # Where a CR names a goal, the queue and `cr-plan` gain
                    # the line that leads to it.
                    door = int(answer.state == GOAL_NAMED and verb in ("queue", "cr-plan"))
                    if count > TODAY_HELP_LINES[verb] + 2 + door:
                        long.append(f"{count} lines, today {TODAY_HELP_LINES[verb]}: "
                                    f"{answer.where()}")
                self.assertEqual(long, [], "\n".join(long))

    def test_no_answer_names_the_command_just_called_with_the_same_arguments(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                again = []
                for answer in self.answers(stack, busy=False):
                    if answer.repair or answer.tried:
                        # A repair's or a tried line's placeholders are the
                        # walk's guesses: the same template named back says
                        # the guess was wrong, not that the client repeats.
                        continue
                    called = answer.called or (HOME_VERB,)
                    for command in answer.named:
                        if repeats_the_call(command, called):
                            again.append(f"`{command.text()}` in {answer.where()}")
                self.assertEqual(again, [], "\n".join(again))

    def test_every_answer_keeps_the_envelopes_form(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                broken = []
                for answer in self.answers(stack):
                    axi = answer.axi
                    missing = [k for k in ENVELOPE_KEYS if k not in axi]
                    if (missing or not isinstance(axi.get("ok"), bool)
                            or not isinstance(axi.get("context"), dict)
                            or not isinstance(axi.get("warnings"), list)
                            or ("help" in axi and not isinstance(axi["help"], list))):
                        broken.append(f"missing {missing}: {answer.where()}")
                self.assertEqual(broken, [], "\n".join(broken))

    # -- whether to send a refused call again (`resend`) ----------------------

    def test_no_accepted_answer_carries_resend(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                carrying = [a.where() for a in self.answers(stack)
                            if a.axi.get("ok") is True and "resend" in a.axi]
                self.assertEqual(carrying, [], "\n".join(carrying))

    def test_every_refusal_on_a_board_that_answers_says_no_and_on_a_busy_one_yes(self):
        # On the walk's board every call is answered: a refusal is the
        # client's own, the board's 4xx, or a filed run's (`no`). The busy
        # board answers every request 503 and stores nothing (`yes`).
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                wrong = [f"resend={a.axi.get('resend')!r}: {a.where()}"
                         for a in self.answers(stack)
                         if a.axi and a.axi.get("ok") is not True
                         and a.axi.get("resend") != ("yes" if a.state == BUSY_LABEL else "no")]
                self.assertEqual(wrong, [], f"{len(wrong)} refusals:\n" + "\n".join(wrong))

    def test_every_refusal_of_every_verb_says_why_in_its_error(self):
        # Every verb the walk called, called once more in a project the board
        # does not hold; and the walk's refusals and the probes': the board's
        # 4xx, a busy board's, and the client's own.
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                once = self.refusers[stack].answers
                walked = {a.called[0] for a in self.walks[stack].answers
                          if a.called and not a.stood_in}
                self.assertEqual(sorted(walked - {a.called[0] for a in once}), [],
                                 f"{stack}: each verb is called in a project the board "
                                 f"does not hold")
                silent = [a.where() for a in [*self.answers(stack), *once]
                          if a.axi and refused(a.axi) and not error_text(a.axi).strip()]
                self.assertEqual(silent, [], f"{len(silent)} refusals say nothing in "
                                 f"`error`:\n" + "\n".join(silent))


if __name__ == "__main__":
    unittest.main()
