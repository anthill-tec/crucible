"""The walk over the clients' answers: from the home view (a client called with
nothing), follow every command an answer's `help[]` names, and see which of the
client's commands are reached.

Not a test module: it holds no `TestCase`.

What the walk reads are REAL answers: every client runs as a subprocess, from
a scratch copy of the fleet, against a real scratch board (`RealBoard`), in a
scratch project put into each of the states where a command is due. A hint
nobody prints never counts.

THE STATES (`WALK_STATES`), each in a project of its own on the one board, so
what the walk does in one state never disturbs another: nothing filed; a
release proposed; a CR planned for it; a CR planned for a goal nobody
registered (`GOAL_NAMED`, the only state whose project names a goal); its
plan filed and open; its cycle
active, read by the orchestrator and by an agent bound to it; a run filed; a
gate passed; a gate failed; the CR closed; the release under way. Each state is set up
through the client itself, and every setting-up call must be accepted.

THE WALK, in each state in that order: call the home view, then follow each
command its `help[]` names, breadth first; a command whose verb the walk has
already followed (in this state or an earlier one) is not followed again, so
each client costs about one call per command plus one home view per state.

- A help line names a command when its first word is one of the client's
  verbs (the text after ` — ` is prose), and so does a part of it in
  parentheses or backquotes that begins with a verb.
- To follow a command the walk runs it AS PRINTED (`as_printed`): it puts
  a value for each placeholder (`<id>`, `<agentId>`, `<orchestrator>`, ...),
  what the state holds for its slot, and the scratch project's folder
  (`--project-dir`), and adds nothing else. A line refused as printed is
  the line's own fault, never the walk's to mend.
- After a state's walk, every other line its answers named, one of each
  verb and set of options, is run once as printed too (`try_every_line`,
  recorded as `tried`).
- A refusal is an answer: what it names is followed like any other. A
  repair it names for its own verb is run after it (`MAX_REPAIRS`), and a
  verb still refused is tried again in each later state. An orchestrator's
  command of another verb it names as what puts it right, one the walk has
  followed already, is run as printed and then the call again (`put_right`).
- `unregister` ends a caller's work, so a state's walk follows it after
  every other command (`LAST_OF_A_STATE`).
- A verb the scratch projects can never bring to success (no toolchain, no
  target, a state the walk does not build) is on `STOOD_IN`, with why: once
  the walk has run it for real and been refused, it reads the help of its
  success too, printed by the client's own `emit_axi` in the client's own
  process (`_STAND_IN_SITECUSTOMIZE`). The lines so read are held to every
  check below.

A command is REACHED when an answer the walk read names it. What the walk
records (`ClientWalk.answers`) is every answer it read, with the command it
ran, so the checks below can run over all of them:

- `unknown_flags`, `missing_required`: a named command is one the client
  takes, its flags known to the verb and its required options given;
- `unfilled_held`: a placeholder left in a slot whose value the answer holds;
- `server_addresses`: a server address an answer tells its caller to call;
- `repeats_the_call`: a named command that is the call just made.

THE COST: about one call per command and one home view per state, each a
subprocess of ~0.1 s (a test run or a gate longer). The seven clients walk at
once, each in a thread of its own against the same board, so the walk takes
about as long as its slowest client rather than seven times one.
"""

import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from unittest import mock

from tests.client import client_fleet_envelope_census_helpers as census
from tests.client.project_create_harness import CLIENT_SCRIPTS, decode_envelope
from tests.client.session_verbs_harness import STRIPPED_ENV
from tests.client.stand_in_dispatcher import write_junit

#: The walk's caller in an orchestrator's states, and the agent in its own.
ORCHESTRATOR = "walk-orchestrator"
AGENT = "walk-red"

#: What a line offered to a caller of another role names in place of the
#: orchestrator's id, which that caller's answer cannot know.
ORCHESTRATOR_PLACEHOLDER = "<orchestrator>"

#: The commands that are the orchestrator's: offered to an agent of another
#: role, a line names `--agent <orchestrator>` and says whose it is.
ORCHESTRATORS_COMMANDS = frozenset({
    "cycle-activate", "cycle-done", "cycle-add", "cycle-skip", "cr-close", "plan-file",
    "plan-backfill", "cr-plan", "cr-depends", "cr-supersede", "cr-void",
    "wave-sequence", "release-propose", "release-start", "release-remove",
    "checkpoint", "stop", "abort", "milestone"})

#: What the states are made of.
CR = "WALK-1"
RELEASE = "9.1.0"
RELEASE_TARGET = "2027-03-01"
CYCLE_LABEL = "a"
COMMIT = "deadbeef0000"

#: The goal the walk's goal-naming CR serves.
WALK_GOAL = "walk-goal"

#: The name the home view is recorded under: the call with no verb at all.
HOME = "(home view)"

#: How long one call may take before the walk records it as unanswered.
CALL_TIMEOUT = 120

#: How many of a refusal's own repairs (the same verb, said otherwise) the
#: walk runs after it, at most.
MAX_REPAIRS = 3

#: The command a state's walk follows after every other: the end of its
#: caller's work, after which a write of its would be refused.
LAST_OF_A_STATE = "unregister"

#: What a placeholder that names its value's kind is filled with, as a
#: caller reading the verb's `--help` would fill it.
PLACEHOLDER_VALUES = {"<outcome>": "passed", "<usd>": "0.25", "<percent>": "37.5",
                      "<ms>": "1798761600000"}

#: The verb whose answer the home view is, for `repeats_the_call`.
HOME_VERB = "status"


# ── reading an answer ─────────────────────────────────────────────────────────

def read_envelope(stdout_text):
    """The `axi` object a call printed: the whole stdout as an envelope, else
    the envelope that begins at its last `axi:` line (a run prints its
    runner's lines before it). `{}` when there is none."""
    axi = decode_envelope(stdout_text)
    if axi is not None:
        return axi
    text = stdout_text or ""
    at = text.rfind("\naxi:")
    if at >= 0:
        axi = decode_envelope(text[at + 1:])
    elif text.startswith("axi:"):
        axi = decode_envelope(text)
    return axi or {}


def help_lines(axi):
    return [str(line) for line in (axi.get("help") or [])]


def error_text(axi):
    error = axi.get("error")
    return "" if error is None else str(error)


def refused(axi):
    """True when `axi` is a refusal: not `ok`, and nothing filed (no run's
    event, no run). A run filed that failed its tests is none."""
    events = axi.get("events")
    filed = bool(isinstance(events, list) and events) or isinstance(axi.get("run"), dict)
    return axi.get("ok") is not True and not filed


# ── the commands a help line names ────────────────────────────────────────────

_PLACEHOLDER = re.compile(r"<[^<>]+>")


@dataclass(frozen=True)
class NamedCommand:
    """One command a help line names: the line, and the command's words, the
    verb first, cut where the line turns to prose."""

    line: str
    words: tuple

    @property
    def verb(self):
        return self.words[0]

    def text(self):
        return " ".join(self.words)


def _split(text):
    try:
        return shlex.split(text)
    except ValueError:
        return text.split()


def _option(subparser, word):
    """The option action `word` (a `--flag` or `--flag=value`) names on
    `subparser`, or None."""
    if subparser is None:
        return None
    return subparser._option_string_actions.get(word.split("=", 1)[0])


def _takes_value(action):
    return action is not None and action.nargs != 0 and not isinstance(
        action, (argparse._StoreTrueAction, argparse._StoreFalseAction,
                 argparse._StoreConstAction, argparse._CountAction,
                 argparse._HelpAction))


def _positionals(subparser):
    if subparser is None:
        return []
    return [a for a in subparser._actions
            if not a.option_strings and a.nargs != argparse.REMAINDER]


def command_words(words, subparser):
    """`words` (the verb first) cut where the command ends: a flag and, when
    it takes one, its value; a positional while the verb has a slot for it;
    the first word that is neither ends the command."""
    kept = [words[0]]
    slots = len(_positionals(subparser))
    i = 1
    while i < len(words):
        word = words[i]
        if word.startswith("--"):
            kept.append(word)
            action = _option(subparser, word)
            if "=" not in word and _takes_value(action) and i + 1 < len(words) \
                    and not words[i + 1].startswith("--"):
                kept.append(words[i + 1])
                i += 1
        elif slots > 0:
            kept.append(word)
            slots -= 1
        else:
            break
        i += 1
    return tuple(kept)


def _command_shaped(kept, words):
    """A part names a command when nothing is left of it after the command
    (`status`, `cycle-done <id>`), or when the command carries a flag or a
    placeholder and prose follows it (`pre-merge-gate --agent a1 for X`).
    `run the gate …` is prose that happens to begin with a verb."""
    if len(kept) == len(words):
        return True
    return any(w.startswith("--") or _PLACEHOLDER.search(w) for w in kept[1:])


def named_commands(lines, verbs):
    """Every command the help `lines` name, in order. A part of a line names
    one when it begins with a verb of `verbs` (`{verb: subparser}`) and is
    command-shaped (`_command_shaped`): the line up to its ` — `, what
    follows a `: ` or a `; ` in it, and a part in parentheses or
    backquotes."""
    found = []
    for line in lines:
        head = line.split(" — ", 1)[0]
        parts = [head]
        parts += [m.group(1) for m in re.finditer(r"[:;] (.+)$", head)]
        parts += re.findall(r"\(([^()]*)\)", line)
        parts += re.findall(r"`([^`]*)`", line)
        seen = set()
        for part in parts:
            words = _split(part.strip().rstrip(",.;"))
            if not words or words[0] not in verbs:
                continue
            kept = command_words(words, verbs[words[0]])
            if kept in seen or not _command_shaped(kept, words):
                continue
            seen.add(kept)
            found.append(NamedCommand(line, kept))
    return found


# ── the checks over a named command ───────────────────────────────────────────

def unknown_flags(command, verbs):
    """The flags of `command` its verb does not take."""
    subparser = verbs[command.verb]
    return [w for w in command.words[1:]
            if w.startswith("--") and _option(subparser, w) is None]


def missing_required(command, verbs):
    """The options its verb requires that `command` does not give."""
    subparser = verbs[command.verb]
    given = {w.split("=", 1)[0] for w in command.words[1:] if w.startswith("--")}
    if "--help" in given:
        # The verb's own help: it runs as it stands, whatever it requires.
        return []
    return [a.option_strings[0] for a in subparser._actions
            if a.option_strings and a.required
            and not given.intersection(a.option_strings)]


def _slots(command, verbs):
    """`(slot kind, word)` for each word of `command` that fills a slot."""
    subparser = verbs[command.verb]
    positionals = _positionals(subparser)
    words = command.words
    slots = []
    i, p = 1, 0
    while i < len(words):
        word = words[i]
        if word.startswith("--"):
            flag, eq, value = word.partition("=")
            if eq:
                slots.append((slot_kind(command.verb, flag), value))
            elif _takes_value(_option(subparser, word)) and i + 1 < len(words):
                slots.append((slot_kind(command.verb, flag), words[i + 1]))
                i += 1
        else:
            if p < len(positionals):
                slots.append((slot_kind(command.verb, positionals[p].dest), word))
            p += 1
        i += 1
    return slots


#: A flag's slot kind, by the verb it is on where that decides it.
def slot_kind(verb, flag_or_dest):
    """What a slot holds: the caller's agent, the active cycle, a pending
    cycle, a session, a CR, a release, a plan, a stored run, or something
    only the caller knows (`None`)."""
    if flag_or_dest in ("--agent",):
        return "agent"
    if flag_or_dest == "--session":
        return "session"
    if flag_or_dest == "--cr":
        return "cr"
    if flag_or_dest == "--release":
        return "release"
    if flag_or_dest == "--label":
        return "release" if verb.startswith("release-") else None
    if flag_or_dest == "--cycle":
        return None if verb == "plan-file" else "active-cycle"
    if flag_or_dest == "--plan":
        return "plan" if verb == "cycle-add" else None
    if flag_or_dest == "cycle_id":
        return "pending-cycle" if verb == "cycle-activate" else "active-cycle"
    if flag_or_dest == "event_id":
        return "run"
    return None


def _given(value):
    return value not in (None, "", [], {})


def _rows(value):
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def held_kinds(axi):
    """The slot kinds whose value `axi`, an answer, holds."""
    held = set()
    ctx = axi.get("context") if isinstance(axi.get("context"), dict) else {}
    verb = str(axi.get("verb") or "")
    if (isinstance(axi.get("agent"), str) and axi.get("agent")) or _given(ctx.get("agentId")):
        held.add("agent")
    active = [ctx.get("cycleId"), axi.get("cycleId")]
    active += [row.get("activeCycleId") for row in _rows(axi.get("plans"))]
    active += [row.get("id") for row in _rows(axi.get("cycles"))
               if row.get("status") == "active"]
    if verb == "cycle-activate" and axi.get("ok") is True:
        active.append(axi.get("cycle"))
    if any(_given(v) for v in active):
        held.add("active-cycle")
    pending = [row.get("id") for row in _rows(axi.get("cycles"))
               if row.get("status") == "pending"]
    if verb == "cycle-add" and axi.get("ok") is True:
        pending.append(axi.get("id"))
    if any(_given(v) for v in pending):
        held.add("pending-cycle")
    if isinstance(axi.get("session"), str) and axi.get("session"):
        held.add("session")
    if (isinstance(axi.get("cr"), str) and axi.get("cr")) or _given(ctx.get("cr")):
        held.add("cr")
    releases = [ctx.get("release")]
    release = axi.get("release")
    releases.append(release.get("label") if isinstance(release, dict) else release)
    proposal = axi.get("proposal")
    if isinstance(proposal, dict):
        releases.append(proposal.get("label"))
    if verb.startswith("release-"):
        releases.append(axi.get("label"))
    if any(_given(v) for v in releases):
        held.add("release")
    if _given(axi.get("planId")) or (verb.startswith("cycle-") and _given(axi.get("plan"))):
        held.add("plan")
    events = axi.get("events")
    if isinstance(events, list) and any(isinstance(e, str) and e for e in events):
        held.add("run")
    return held


def unfilled_held(command, verbs, axi):
    """The placeholders `command` leaves in a slot whose value `axi` holds,
    as `(slot kind, word)`. `<orchestrator>` is no such slot: the answer
    holds its caller's id, never the orchestrator's."""
    held = held_kinds(axi)
    return [(kind, word) for kind, word in _slots(command, verbs)
            if kind in held and _PLACEHOLDER.search(word)
            and word != ORCHESTRATOR_PLACEHOLDER]


# A method and a path, or an `/api/v2/` path that no `http(s)://host` carries.
_METHOD_AND_PATH = re.compile(r"\b(GET|POST|PUT|PATCH|DELETE|HEAD)\s+\S*/")
_BARE_API_PATH = re.compile(r"(?<![\w.:\]\-])/api/v2/")


def server_addresses(text):
    """What in `text` tells its reader to call a server address: a method
    with a path (`POST /api/v2/…`, `PATCH …/plans/…`), or a bare
    `/api/v2/…` path. A whole URL (`http://host:port/…`) said as a fact is
    not one."""
    found = [m.group(0) for m in _METHOD_AND_PATH.finditer(text)]
    found += [m.group(0) for m in _BARE_API_PATH.finditer(text)]
    return found


def assert_help_names_a_command_and_no_address(test, axi, verbs, context=""):
    """`test` fails unless `axi`'s help names at least one command of
    `verbs` and no line of it, nor its error, names a server address."""
    lines = help_lines(axi)
    test.assertTrue(named_commands(lines, verbs),
                    f"the help names a command of the client: {lines!r} {context}")
    test.assertEqual([line for line in lines if server_addresses(line)], [],
                     f"no help line names a server address {context}")
    test.assertEqual(server_addresses(error_text(axi)), [],
                     f"the error names no server address {context}")


def _shape(words):
    """`(verb, its options)` of a command's words: the lines of one shape
    need the same options."""
    return (words[0], frozenset(w.split("=", 1)[0] for w in words[1:] if w.startswith("--")))


def repeats_the_call(command, called):
    """True when `command` names `called` (the words of the command just
    run, the verb first) again with the same arguments."""
    if not called or command.verb != called[0]:
        return False
    return sorted(command.words[1:]) == sorted(called[1:])


# ── one answer and one client's walk ─────────────────────────────────────────

@dataclass
class Answer:
    """One call the walk made and what it answered. `named` is the commands
    the help names; `followed` whether the walk followed them (a probe's
    are not); `called` the command as named, before the walk completed it;
    `argv` the call as run."""

    stack: str
    state: str
    identity: str
    called: tuple
    argv: list
    exit: object
    axi: dict
    named: list = field(default_factory=list)
    followed: bool = True
    seconds: float = 0.0
    stood_in: bool = False
    #: The call was a repair a refusal named, its placeholders filled by
    #: the walk's guess: the same template named back says the guess was
    #: wrong, not that the client repeats the call.
    repair: bool = False
    #: The call was a line the walk did not follow, run once as printed
    #: after the state's walk (`ClientWalk.try_every_line`).
    tried: bool = False

    def where(self):
        shown = " ".join(self.called) if self.called else HOME
        shown += " (its success, stood in)" if self.stood_in else ""
        return (f"{self.stack} [{self.state}, as {self.identity}] `{shown}` "
                f"(exit {self.exit}) answered help={help_lines(self.axi)!r} "
                f"error={error_text(self.axi)!r}")


@dataclass
class WalkState:
    """A state of the project: its name, who calls in it, and the setting-up
    steps that put a fresh project there. `follows_again` names the verbs
    this state follows again, though an earlier state followed them, when an
    answer followed in it names them: what they answer here, and nowhere
    else, leads to a command of its own."""

    name: str
    identity: str
    steps: tuple
    follows_again: tuple = ()


def _register_orchestrator(walk, ctx):
    walk.setup(ctx, "register", "--agent", ORCHESTRATOR, "--role", "ORCHESTRATOR")


def _propose(walk, ctx):
    walk.setup(ctx, "release-propose", "--label", RELEASE, "--target", RELEASE_TARGET,
               "--agent", ORCHESTRATOR)


def _plan_cr(walk, ctx):
    walk.setup(ctx, "cr-plan", "--cr", CR, "--release", RELEASE, "--wave", "1",
               "--title", "the walk", "--agent", ORCHESTRATOR)


def _plan_cr_for_a_goal(walk, ctx):
    walk.setup(ctx, "cr-plan", "--cr", CR, "--release", RELEASE, "--wave", "1",
               "--title", "the walk", "--goal", WALK_GOAL, "--agent", ORCHESTRATOR)


def _file_plan(walk, ctx):
    axi = walk.setup(ctx, "plan-file", "--cr", CR, "--cycle", CYCLE_LABEL,
                     "--cycle-kind", "red-green", "--release", RELEASE, "--wave", "1",
                     "--title", "the walk", "--agent", ORCHESTRATOR)
    ctx["plan"] = str(axi.get("planId"))
    ctx["cycle"] = str(_rows(axi.get("cycles"))[0]["id"])


def _activate(walk, ctx):
    walk.setup(ctx, "cycle-activate", ctx["cycle"], "--agent", ORCHESTRATOR)


def _register_agent(walk, ctx):
    walk.setup(ctx, "register", "--agent", AGENT, "--role", "RED", "--cycle", ctx["cycle"])


def _file_run(walk, ctx):
    folder = write_junit(Path(ctx["dir"]) / "walk-reports",
                         [("walk_passes", "pass")])
    axi = walk.setup(ctx, "auto-ingest", "--agent", AGENT, "--reports", str(folder))
    events = [e for e in (axi.get("events") or []) if isinstance(e, str)]
    ctx["run"] = events[0] if events else "evt-none"


def _gate(outcome):
    def step(walk, ctx):
        walk.setup(ctx, "gate-report", "--outcome", outcome, "--commit", COMMIT,
                   "--agent", ORCHESTRATOR)
    step.__name__ = f"_gate_{outcome}"
    return step


def _close_cr(walk, ctx):
    walk.setup(ctx, "cycle-done", ctx["cycle"], "--agent", ORCHESTRATOR)
    walk.setup(ctx, "cr-close", "--commit", COMMIT, "--cr", CR,
               "--accept-failing-gate", "the walk closes it", "--agent", ORCHESTRATOR)


def _start_release(walk, ctx):
    walk.setup(ctx, "release-start", "--label", RELEASE, "--commit", COMMIT,
               "--agent", ORCHESTRATOR)


def _forget_env(walk, ctx):
    """The project's folder as a fresh project has it: its board declared,
    no `.env`, so no project key."""
    (Path(ctx["dir"]) / ".env").unlink()


_PLAN_OPEN = (_register_orchestrator, _propose, _plan_cr, _file_plan)
_CYCLE_ACTIVE = _PLAN_OPEN + (_activate,)
_RUN_FILED = _CYCLE_ACTIVE + (_register_agent, _file_run)

#: The state of a folder with no `.env`: the walk begins there.
FRESH = "a fresh project, no .env"

#: The one state whose project names a goal: its CR serves `WALK_GOAL`,
#: which nobody registered. Every other state's project has no goal.
GOAL_NAMED = "a CR planned for a goal"

WALK_STATES = (
    WalkState(FRESH, ORCHESTRATOR, (_forget_env,)),
    WalkState("nothing filed", ORCHESTRATOR, ()),
    WalkState("a release proposed", ORCHESTRATOR, (_register_orchestrator, _propose)),
    WalkState("a CR planned", ORCHESTRATOR, (_register_orchestrator, _propose, _plan_cr)),
    # The queue there names `goal`: it is followed again, from the home view.
    WalkState(GOAL_NAMED, ORCHESTRATOR, (_register_orchestrator, _propose, _plan_cr_for_a_goal),
              follows_again=("queue",)),
    WalkState("a plan open", ORCHESTRATOR, _PLAN_OPEN),
    WalkState("a cycle active", ORCHESTRATOR, _CYCLE_ACTIVE),
    WalkState("a cycle active, the agent's own", AGENT, _CYCLE_ACTIVE + (_register_agent,)),
    WalkState("a run filed", AGENT, _RUN_FILED),
    WalkState("a gate passed", ORCHESTRATOR, _RUN_FILED + (_gate("passed"),)),
    WalkState("a gate failed", ORCHESTRATOR, _RUN_FILED + (_gate("failed"),)),
    WalkState("its CR closed", ORCHESTRATOR, _RUN_FILED + (_gate("passed"), _close_cr)),
    WalkState("a release under way", ORCHESTRATOR, _RUN_FILED + (_start_release,)),
)


#: Words a probe fills from its project: its reports folder, its active cycle.
REPORTS = "{reports}"
ACTIVE_CYCLE = "{active-cycle}"


def probe_words(words, ctx):
    """`words` as a probe in the project `ctx` runs them: `REPORTS` and
    `ACTIVE_CYCLE` replaced by its reports folder and its active cycle."""
    return tuple(ctx["reports"] if w == REPORTS else ctx.get("cycle", "1")
                 if w == ACTIVE_CYCLE else w for w in words)

#: The setting-up steps of the states a probe may start from.
PLAN_OPEN_STEPS = _PLAN_OPEN
CYCLE_ACTIVE_STEPS = _CYCLE_ACTIVE


class SetupRefused(RuntimeError):
    """A setting-up call was not accepted: the state was never reached."""


def client_verbs(stack, script, added_verb=None):
    """`{verb: subparser}` from the client's own argparse, with `added_verb`
    added the way `added_verb_environment` adds it to the running client."""
    if added_verb is None:
        return census.enumerate_verbs(stack, Path(script))
    original = argparse.ArgumentParser.add_subparsers

    def add_subparsers(self, **kwargs):
        action = original(self, **kwargs)
        if kwargs.get("dest") == "cmd":
            action.add_parser(added_verb, help="a command added after the walk")
        return action

    with mock.patch.object(argparse.ArgumentParser, "add_subparsers", add_subparsers):
        return census.enumerate_verbs(f"{stack}-added", Path(script))


_ADDED_VERB_SITECUSTOMIZE = '''\
import argparse

_original = argparse.ArgumentParser.add_subparsers


def _add_subparsers(self, **kwargs):
    action = _original(self, **kwargs)
    if kwargs.get("dest") == "cmd":
        action.add_parser({verb!r}, help="a command added after the walk")
    return action


argparse.ArgumentParser.add_subparsers = _add_subparsers
'''


#: A `sitecustomize` that makes the client answer the verb
#: `CRUCIBLE_WALK_STAND_IN` with a success of it, printed through its own
#: `emit_axi` in its own process: its parser built (its verbs, its own next
#: steps noted) and the command line parsed as for the real call, only the
#: verb's work left out. `CRUCIBLE_WALK_STAND_IN_FILES` set, the success
#: filed a run. Any other `sitecustomize` on the path runs after it.
_STAND_IN_SITECUSTOMIZE = '''\
import argparse
import os
import sys

_VERB = os.environ.get("CRUCIBLE_WALK_STAND_IN")


def _stand_in(args):
    axi = sys.modules["__main__"]._axi()
    fields = {}
    if os.environ.get("CRUCIBLE_WALK_STAND_IN_FILES"):
        fields["events"] = [os.environ["CRUCIBLE_WALK_STAND_IN_FILES"]]
        fields["run"] = {"passed": 1, "failed": 0, "pending": 0, "total": 1, "files": 1}
    context = axi.axi_context(os.environ.get("CRUCIBLE_WALK_STAND_IN_KEY"),
                              agent_id=getattr(args, "agent", None))
    axi.emit_axi(_VERB, True, fields, context, [])
    return 0


if _VERB:
    _parse_args = argparse.ArgumentParser.parse_args

    def _parse_stood_in(self, *a, **k):
        args = _parse_args(self, *a, **k)
        if getattr(args, "cmd", None) == _VERB and getattr(args, "func", None) is not None:
            args.func = _stand_in
        return args

    argparse.ArgumentParser.parse_args = _parse_stood_in

for _entry in os.environ.get("PYTHONPATH", "").split(os.pathsep)[1:]:
    _other = os.path.join(_entry, "sitecustomize.py")
    if _entry and os.path.isfile(_other):
        with open(_other, encoding="utf-8") as _fh:
            exec(compile(_fh.read(), _other, "exec"))
        break
'''

#: The event id a stood-in success that files a run names.
STAND_IN_EVENT = "evt-walk-stand-in"


@dataclass(frozen=True)
class StandIn:
    """Why a verb never succeeds in the walk's scratch projects, the words
    of the refusal it gets there (a pattern its `error` matches), and
    whether its success files a run."""

    reason: str
    refusal: str
    files: bool = False


_NO_TARGET = StandIn("the scratch project declares no target for the tier and has no "
                     "runner to run one", r"no \w+ target is declared for this stack",
                     files=True)
_NO_EDA_SUITE = StandIn("the scratch project declares no eda suite, and the walk has no "
                        "KiCad", r"declares no eda entry", files=True)
_NO_FIX_YET = StandIn("a fix cycle follows a done VERIFY cycle, and the walk calls it on "
                      "a plan that is closed, or that holds no done VERIFY",
                      r"is closed — cannot append cycles")

#: The verbs the walk reads the success of without reaching it, per client,
#: and why (`StandIn`). A verb that succeeds in the walk is not here, nor is
#: one its client refuses whatever the project declares
#: (`REFUSED_WHATEVER_DECLARED`).
STOOD_IN = {
    "python": {"cycle-add": _NO_FIX_YET, "unit": _NO_TARGET, "integration": _NO_TARGET,
               "module": _NO_TARGET},
    "bun": {"cycle-add": _NO_FIX_YET, "unit": _NO_TARGET, "integration": _NO_TARGET,
            "module": _NO_TARGET},
    "rust": {"cycle-add": _NO_FIX_YET, "e2e": _NO_TARGET},
    "mvn": {"cycle-add": _NO_FIX_YET, "e2e": _NO_TARGET},
    "arduino": {"cycle-add": _NO_FIX_YET, "integration": _NO_TARGET,
                "module": _NO_TARGET},
    "go": {"cycle-add": _NO_FIX_YET, "unit": _NO_TARGET, "integration": _NO_TARGET,
           "module": _NO_TARGET},
    "eda": {"cycle-add": _NO_FIX_YET, "unit": _NO_TARGET, "integration": _NO_TARGET,
            "module": _NO_TARGET,
            "check": StandIn("the scratch project maps no SKiDL netlist, and the walk "
                           "has no SKiDL", r"`netlist` .* is not mapped"),
            "pre-merge-gate": _NO_EDA_SUITE, "regression": _NO_EDA_SUITE},
}

#: The verbs a client refuses whatever the project declares: never stood in.
REFUSED_WHATEVER_DECLARED = {"mvn": frozenset({"bdd"}), "rust": frozenset({"bdd"})}


def added_verb_environment(directory, verb):
    """`{PYTHONPATH: directory}` after writing there a `sitecustomize` that
    gives every client started with it one more command, `verb`, which no
    answer names: a command added later, with no change to the client."""
    Path(directory).mkdir(parents=True, exist_ok=True)
    (Path(directory) / "sitecustomize.py").write_text(
        _ADDED_VERB_SITECUSTOMIZE.format(verb=verb), encoding="utf-8")
    return {"PYTHONPATH": str(directory)}


class ClientWalk:
    """The walk of one client: `run()` walks every state and fills
    `answers`, `reached`, `seconds`; a state that could not be set up is in
    `refused_setups`."""

    def __init__(self, stack, script, verbs, board, fake_bin, extra_env=None,
                 states=WALK_STATES, stood_in=None, every_line=False):
        self.stack = stack
        self.script = Path(script)
        self.verbs = verbs
        self.board = board
        self.fake_bin = Path(fake_bin)
        self.extra_env = dict(extra_env or {})
        self.states = states
        self.answers = []
        self.followed = set()
        # `(state, verb)` for each verb a state followed again (`follows_again`).
        self.followed_again = set()
        self.pending = {}
        self.stood_in = dict(stood_in or {})
        self.stood_in_read = set()
        self.every_line = every_line
        self.refused_setups = []
        self.contexts = {}
        self.scratch = Path(tempfile.mkdtemp(prefix=f"command-walk-{stack}-"))
        self._folder_lock = threading.Lock()
        self.seconds = 0.0

    # -- the project and the call ---------------------------------------------

    def environment(self):
        env = {k: v for k, v in os.environ.items()
               if k not in STRIPPED_ENV and k not in ("CRUCIBLE_URL", "CRUCIBLE_BASE")}
        env["PATH"] = str(self.fake_bin) + os.pathsep + env.get("PATH", "")
        env["ARDUINO_CLI"] = str(self.fake_bin / "arduino-cli")
        env.update(self.extra_env)
        return env

    def project(self, label, board_url=None):
        """A fresh project on the board, and a project directory for it that
        declares the board (or `board_url`) and holds what the stack's runs
        need."""
        created = self.board.http("/api/v2/projects", {"name": f"walk {self.stack} {label}"})
        if not created.get("ok"):
            raise SetupRefused(f"{self.stack}: the board created no project: {created!r}")
        key = created["project"]["key"]
        directory = census._make_project_dir(self.stack)
        # The walk and a probe of the same walk may make a project at once:
        # the folder is named and moved under one lock, so each has its own.
        with self._folder_lock:
            moved = self.scratch / f"project-{len(list(self.scratch.iterdir()))}"
            shutil.move(str(directory), moved)
        lines = [f"CRUCIBLE_PROJECT_KEY={key}\n"]
        if self.stack == "arduino":
            lines.append(f"CRUCIBLE_PROJECT_NAME=walk-{label.replace(' ', '-')}\n")
        (moved / ".env").write_text("".join(lines), encoding="utf-8")
        census.declare_and_require_board(moved, board_url or self.board.base,
                                         f"the {self.stack} walk")
        return {"dir": str(moved), "key": key}

    def call(self, ctx, argv, timeout=CALL_TIMEOUT, env=None):
        """Run the client with `argv` in the project, `env` added to its
        environment; `(exit, axi, seconds)`."""
        started = time.monotonic()
        try:
            result = subprocess.run(
                [sys.executable, str(self.script), *argv], cwd=ctx["dir"],
                env={**self.environment(), **(env or {})}, capture_output=True, text=True,
                timeout=timeout, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            return None, {}, time.monotonic() - started
        return result.returncode, read_envelope(result.stdout), time.monotonic() - started

    def with_project_dir(self, verb, argv, ctx):
        subparser = self.verbs.get(verb)
        if _option(subparser, "--project-dir") is not None and "--project-dir" not in argv:
            return [*argv, "--project-dir", ctx["dir"]]
        return list(argv)

    def setup(self, ctx, verb, *argv):
        code, axi, _seconds = self.call(ctx, self.with_project_dir(verb, [verb, *argv], ctx))
        if code != 0 or axi.get("ok") is not True:
            raise SetupRefused(
                f"{self.stack}: setting up `{verb} {' '.join(argv)}` was not "
                f"accepted (exit {code}): {axi!r}")
        return axi

    # -- following a named command --------------------------------------------

    def value_for(self, kind, action, ctx, identity, word=None):
        if word == ORCHESTRATOR_PLACEHOLDER:
            # An orchestrator's command offered to another caller: the
            # orchestrator of the state is the walk's.
            return ORCHESTRATOR
        if word == "<role>" and action is not None and not action.choices:
            # The caller's own role, which it knows when the board did not say
            # and the verb names no choice of one.
            return "ORCHESTRATOR" if identity == ORCHESTRATOR else "RED"
        if action is not None and action.dest == "project_dir":
            return ctx["dir"]
        if action is not None and action.dest == "reports":
            # A folder holding a report, as a runner that wrote one leaves it.
            if "reports" not in ctx:
                ctx["reports"] = str(write_junit(Path(ctx["dir"]) / "walk-reports",
                                                 [("walk_passes", "pass")]))
            return ctx["reports"]
        if kind == "agent":
            return identity
        if kind in ("active-cycle", "pending-cycle"):
            return ctx.get("cycle", "1")
        if kind == "cr":
            return CR
        if kind == "release":
            return RELEASE
        if kind == "plan":
            return ctx.get("plan", "1")
        if kind == "run":
            return ctx.get("run", "evt-none")
        if kind == "session":
            return "ses-walk-none"
        if action is not None and action.dest == "commit":
            return COMMIT
        if action is not None and action.dest in ("target",):
            return RELEASE_TARGET
        if action is not None and action.dest in ("wave",):
            return "1"
        if action is not None and action.choices:
            return str(list(action.choices)[0])
        if action is not None and action.type is int:
            return "1"
        if action is not None and action.dest in ("cycle", "label") and kind is None:
            return CYCLE_LABEL
        if action is not None and action.dest in ("crs",):
            return CR
        if action is not None and action.dest == "token":
            # One project per scratch folder: a token of its own.
            # The walk's scratch folder in it too: two walks of one client
            # run at once on one board, and a token names one project.
            folder = re.sub(r"[^a-z0-9-]", "-", Path(ctx["dir"]).parent.name.lower())
            return f"walk-token-{folder}-{Path(ctx['dir']).name}"
        return "walk"

    def as_printed(self, command, ctx, identity):
        """The argv of `command` as it stands: a value for each `<…>` and
        the scratch project's folder (`--project-dir`), nothing else added."""
        return self.runnable(command, ctx, identity, complete=False)

    def runnable(self, command, ctx, identity, complete=True):
        """The argv that follows `command`: its placeholders filled, what the
        verb requires added, and `--agent` and `--project-dir` given; with
        `complete` false, only the placeholders filled and `--project-dir`
        given (`as_printed`)."""
        verb = command.verb
        subparser = self.verbs[verb]
        positionals = _positionals(subparser)
        argv = [verb]
        words = command.words
        i, p = 1, 0
        while i < len(words):
            word = words[i]
            if word.startswith("--"):
                flag, eq, value = word.partition("=")
                action = _option(subparser, flag)
                if eq:
                    argv.append(word if not _PLACEHOLDER.search(value) else
                                f"{flag}={self.value_for(slot_kind(verb, flag), action, ctx, identity, value)}")
                else:
                    argv.append(word)
                    if _takes_value(action) and i + 1 < len(words):
                        value = words[i + 1]
                        if value in PLACEHOLDER_VALUES:
                            value = PLACEHOLDER_VALUES[value]
                        elif _PLACEHOLDER.search(value):
                            value = self.value_for(slot_kind(verb, flag), action, ctx, identity,
                                                   value)
                        argv.append(value)
                        i += 1
            else:
                action = positionals[p] if p < len(positionals) else None
                argv.append(self.value_for(slot_kind(verb, action.dest), action, ctx, identity,
                                           word)
                            if _PLACEHOLDER.search(word) and action is not None else word)
                p += 1
            i += 1
        if not complete:
            return self.with_project_dir(verb, argv, ctx)
        for action in positionals[p:]:
            if action.nargs in (None, 1, "+"):
                argv.append(self.value_for(slot_kind(verb, action.dest), action, ctx, identity))
        given = {w.split("=", 1)[0] for w in argv if w.startswith("--")}
        for action in subparser._actions:
            if not action.option_strings or given.intersection(action.option_strings):
                continue
            if action.required or action.option_strings[0] == "--agent":
                flag = action.option_strings[0]
                argv += [flag, self.value_for(slot_kind(verb, flag), action, ctx, identity)]
        return self.with_project_dir(verb, argv, ctx)

    def read(self, state, identity, ctx, called, argv, followed=True, repair=False):
        code, axi, seconds = self.call(ctx, argv)
        named = named_commands(help_lines(axi), self.verbs)
        answer = Answer(self.stack, state.name, identity, tuple(called), list(argv), code,
                        axi, named, followed, seconds, repair=repair)
        self.answers.append(answer)
        return answer

    def read_stood_in(self, state, ctx, command, argv):
        """The answer the client prints for a success of `command` (run as
        `argv`), through its own printing (`_STAND_IN_SITECUSTOMIZE`)."""
        directory = self.scratch / "stand-in"
        directory.mkdir(exist_ok=True)
        (directory / "sitecustomize.py").write_text(_STAND_IN_SITECUSTOMIZE, encoding="utf-8")
        env = {"CRUCIBLE_WALK_STAND_IN": command.verb, "CRUCIBLE_WALK_STAND_IN_KEY": ctx["key"],
               "PYTHONPATH": os.pathsep.join(
                   p for p in (str(directory), self.extra_env.get("PYTHONPATH")) if p)}
        if self.stood_in[command.verb].files:
            env["CRUCIBLE_WALK_STAND_IN_FILES"] = STAND_IN_EVENT
        code, axi, seconds = self.call(ctx, argv, env=env)
        named = named_commands(help_lines(axi), self.verbs)
        answer = Answer(self.stack, state.name, state.identity, tuple(command.words), list(argv),
                        code, axi, named, True, seconds, stood_in=True)
        self.answers.append(answer)
        return answer

    def walk_state(self, state):
        ctx = self.project(state.name)
        self.contexts[state.name] = ctx
        for step in state.steps:
            step(self, ctx)
        home = self.read(state, state.identity, ctx, (), [])
        # A command refused in an earlier state is tried again in this one:
        # its success is what names what follows it.
        frontier = deque([*home.named, *self.pending.values()])
        tried = set()
        # A verb this state follows again, once, when a followed answer of
        # this state names it.
        again = set(state.follows_again)
        while frontier:
            command = frontier.popleft()
            if command.verb == LAST_OF_A_STATE and any(
                    c.verb != LAST_OF_A_STATE for c in frontier):
                # The caller's work ends with it: every other command first.
                frontier.append(command)
                continue
            # A verb is followed until one of its lines is accepted; each line
            # of another shape is one more way to it.
            if command.verb in again and "--help" not in command.words and any(
                    command in a.named for a in self.answers
                    if a.state == state.name and a.followed):
                again.discard(command.verb)
                self.followed_again.add((state.name, command.verb))
            elif command.verb in self.followed or _shape(command.words) in tried \
                    or "--help" in command.words:
                # `--help` reads the verb's help, never an envelope.
                continue
            tried.add(_shape(command.words))
            start = len(self.answers)
            self.follow(state, ctx, command)
            # What a refusal names counts as a success's does: a command
            # reached only through another's refusal is reached.
            frontier.extend(c for a in self.answers[start:] for c in a.named)
        if self.every_line:
            self.try_every_line(state, ctx)

    def try_every_line(self, state, ctx):
        """Run once, as printed, each line an answer of `state` named that
        the walk did not run: one of each verb and set of options. Each is
        recorded unfollowed (`Answer.tried`), after the state's walk, so
        what it does to the project changes nothing the walk read."""
        ran = {_shape(a.called) for a in self.answers
               if a.state == state.name and a.called}
        named = [c for a in self.answers if a.state == state.name and not a.stood_in
                 for c in a.named]
        for command in named:
            shape = _shape(command.words)
            if shape in ran or "--help" in command.words or "--format" in shape[1]:
                # `--format` asks for another form than the envelope.
                continue
            ran.add(shape)
            argv = self.as_printed(command, ctx, state.identity)
            answer = self.read(state, state.identity, ctx, command.words, argv,
                               followed=False)
            answer.tried = True
            for repair in self.repairs(answer, command, argv):
                if not refused(answer.axi):
                    break
                ran.add(_shape(repair.words))
                argv = self.as_printed(repair, ctx, state.identity)
                answer = self.read(state, state.identity, ctx, repair.words, argv,
                                   followed=False, repair=True)
                answer.tried = True

    @staticmethod
    def repairs(answer, command, argv):
        """The lines `answer`, a refusal of `command` run as `argv`, names for
        the same verb said otherwise: with an option the call as run did not
        give, or without one it gave. `then re-run `unit`` is the same call
        again, and `--help` no call."""
        def flags(words):
            return {w.split("=", 1)[0] for w in words
                    if w.startswith("--") and w.split("=", 1)[0] != "--project-dir"}
        given = flags(argv)
        return [c for c in answer.named if c.verb == command.verb and "--help" not in c.words
                and flags(c.words) != given][:MAX_REPAIRS]

    def put_right(self, state, ctx, command, argv, answer):
        """When `answer`, a refusal of `command` run as `argv`, names an
        orchestrator's command of another verb the walk has followed already
        (so it would not be followed again), as what puts it right: run the
        first such line as printed and, when it is accepted, the call again.
        Answers the last answer read."""
        remedy = next((c for c in answer.named if c.verb != command.verb
                       and c.verb in ORCHESTRATORS_COMMANDS and c.verb in self.followed
                       and "--help" not in c.words), None)
        if remedy is None:
            return answer
        put = self.read(state, state.identity, ctx, remedy.words,
                        self.as_printed(remedy, ctx, state.identity), repair=True)
        if refused(put.axi):
            return answer
        return self.read(state, state.identity, ctx, command.words, argv, repair=True)

    def follow(self, state, ctx, command):
        """Run `command` in `state`, and when it is refused, each repair its
        refusal names for the same verb, until one is not refused. Answers
        the last answer read. A verb never accepted stays `pending`."""
        argv = self.as_printed(command, ctx, state.identity)
        answer = self.read(state, state.identity, ctx, command.words, argv)
        for repair in self.repairs(answer, command, argv):
            if not refused(answer.axi):
                break
            argv = self.as_printed(repair, ctx, state.identity)
            answer = self.read(state, state.identity, ctx, repair.words, argv, repair=True)
        if refused(answer.axi):
            answer = self.put_right(state, ctx, command, argv, answer)
        if refused(answer.axi) and command.verb in self.stood_in \
                and command.verb not in self.stood_in_read:
            # Refused for real first; then the help of its success, which
            # the scratch project cannot reach.
            self.stood_in_read.add(command.verb)
            answer = self.read_stood_in(state, ctx, command, argv)
        if refused(answer.axi):
            self.pending.setdefault(command.verb, command)
        else:
            self.followed.add(command.verb)
            self.pending.pop(command.verb, None)
        return answer

    def probe(self, label, commands, steps=(), identity=ORCHESTRATOR, board_url=None,
              project_key=None):
        """Call each of `commands` (word tuples, the verb first; `()` is the
        home view) once, as given and with `--project-dir`, in a fresh
        project put through `steps`; answers `(ctx, answers)`, the answers
        not followed. `board_url` points the project at another address (a
        proxy); `project_key` names a project the board does not hold."""
        state = WalkState(label, identity, steps)
        ctx = self.project(label, board_url)
        if project_key is not None:
            (Path(ctx["dir"]) / ".env").write_text(
                f"CRUCIBLE_PROJECT_KEY={project_key}\n"
                + ("CRUCIBLE_PROJECT_NAME=walk-unknown\n" if self.stack == "arduino" else ""),
                encoding="utf-8")
        for step in steps:
            step(self, ctx)
        self.contexts[label] = ctx
        ctx.setdefault("reports", str(write_junit(Path(ctx["dir"]) / "probe-reports",
                                                  [("probe_passes", "pass")])))
        answers = []
        for words in commands:
            words = probe_words(words, ctx)
            argv = [] if not words else self.with_project_dir(words[0], list(words), ctx)
            answers.append(self.read(state, identity, ctx, words, argv, followed=False))
        return ctx, answers

    def run(self):
        started = time.monotonic()
        try:
            for state in self.states:
                try:
                    self.walk_state(state)
                except SetupRefused as refused:
                    self.refused_setups.append(f"[{state.name}] {refused}")
        finally:
            self.seconds = time.monotonic() - started
        return self

    @property
    def reached(self):
        return {command.verb for answer in self.answers if answer.followed
                for command in answer.named}

    def unreached(self):
        return sorted(set(self.verbs) - self.reached)

    def close(self):
        shutil.rmtree(self.scratch, ignore_errors=True)


def unreached_message(walk):
    """What a walk that missed commands says: which, and on which client."""
    return (f"{walk.stack}: {len(walk.unreached())} command(s) no answer names, "
            f"from the home view through {len(walk.states)} states: "
            f"{', '.join(walk.unreached())}")


_WANTED = re.compile(r"\b(required|requires|missing|supply)\b", re.I)
_A_FLAG = re.compile(r"(?<![\w-])--[a-z][\w-]*")


def warning_codes(axi):
    return [str(w.get("code")) for w in axi.get("warnings") or [] if isinstance(w, dict)]


def for_want_of_something(answer):
    """True when `answer` refused its call for want of something the line
    could have named: the parser's refusal (exit 2), the client's want of an
    agent, or an `error` that says an option is required or missing."""
    if answer.exit == 2:
        return True
    if not refused(answer.axi):
        return False
    if "agent-identity-required" in warning_codes(answer.axi):
        return True
    told = error_text(answer.axi)
    return bool(_WANTED.search(told) and _A_FLAG.search(told))


def refused_as_what_a_scratch_project_cannot_have(answer, stood_in):
    """True when `answer` is the refusal its verb's stand-in names
    (`STOOD_IN`): what a scratch project cannot have, with its reason."""
    verb = answer.called[0] if answer.called else ""
    stand_in = stood_in.get(verb)
    return stand_in is not None and refused(answer.axi) and bool(
        re.search(stand_in.refusal, error_text(answer.axi)))


def walk_all(walks):
    """Run `walks` at once, one thread each; answers them."""
    with ThreadPoolExecutor(max_workers=max(1, len(walks))) as pool:
        return list(pool.map(lambda w: w.run(), walks))


__all__ = [
    "ACTIVE_CYCLE", "AGENT", "Answer", "assert_help_names_a_command_and_no_address", "CLIENT_SCRIPTS", "COMMIT", "CR",
    "CYCLE_ACTIVE_STEPS", "ClientWalk", "HOME", "PLAN_OPEN_STEPS", "REPORTS",
    "RELEASE_TARGET",
    "HOME_VERB", "NamedCommand", "ORCHESTRATOR", "RELEASE", "SetupRefused",
    "WALK_STATES", "WalkState", "added_verb_environment", "client_verbs",
    "command_words", "error_text", "held_kinds", "help_lines", "missing_required",
    "named_commands", "probe_words", "read_envelope", "refused", "repeats_the_call",
    "REFUSED_WHATEVER_DECLARED", "server_addresses", "STAND_IN_EVENT", "StandIn", "STOOD_IN",
    "slot_kind", "unfilled_held", "unknown_flags", "unreached_message", "walk_all",
    "FRESH", "GOAL_NAMED", "WALK_GOAL", "ORCHESTRATOR_PLACEHOLDER", "ORCHESTRATORS_COMMANDS", "for_want_of_something",
    "refused_as_what_a_scratch_project_cannot_have", "warning_codes",
]
