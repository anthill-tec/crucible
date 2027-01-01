"""What an answer names next: the table of which command follows which, and
the rules that fill it from the answer, shared by the client fleet.

Every answer a client prints says in `help[]` what its caller is likely to
need next, as commands of that client that run as they stand. An agent that
starts from the home view (a client called with nothing) and follows them
reaches every command the client has. This module is where that is decided,
once for the seven clients:

- `NEXT_STEPS` is the chain: for each verb, the next things the caller who
  ran it is likely to need, at most two lines beyond the verb's own help.
  The home view opens a few doors by the state it finds (`home_steps`), and
  each of them opens the next: an orchestrator with nothing under way, one
  with a cycle active, an agent, a reader, a release. Rare and exceptional
  commands (`cr-void`, `plan-backfill`, `release-remove`, `abort`) stand where
  someone who may need them is, with the few words that say when; never on
  the home view.
- A client adds only the commands it alone has (`add_next_steps`); a chain
  line naming a command the client does not have is never printed, and a flag
  its verb does not take is left out of it.
- What the answer holds is filled in (`held_values`): its agent, its active
  or pending cycle, its session, CR, release, plan and run. What it does not
  hold stays a placeholder. An option the verb requires is added; a line the
  verb or the board wrote keeps its words otherwise.
- A refusal (`ok` false, nothing filed) gains no line of the chain: it says
  what puts it right, in its own words and the board's, said as commands.
  Left with none, it names one line that is true: the project created when
  the board does not know it, else the read that shows the state it was
  refused on (`REFUSAL_READS`), else the verb's own `--help`. A run filed
  that failed its tests is no refusal: its chain stays, less what holds only
  once a gate passed. A filled-in value that is not one plain word is quoted.
- No line tells its caller to call a server address (`GET /api/...`): a line
  of the board's own help that does is said as the command that does it
  (`ADDRESS_COMMANDS`), or left out. An `error` that carries the board's
  answer whole (`HTTP 409: {...}`) carries its words alone.
- A board that was busy kept nothing, and is never said to be checked for
  whether it runs (`BUSY_LINE`); a board that was not reached gets no chain.
- No chain line names the command just called with the same arguments, nor
  does a line the verb wrote, word for word; a line asking to run the call
  again once something is put right stays.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, binds `_core` to a view of its own namespace,
and calls `complete_help` on every envelope as `axi_object` assembles it. The
client's own verbs reach it through `note_client_verbs`, called by the
core's `UsageParser` as the client builds its verb list: with no verb list
(a core function called on its own) nothing is added and nothing filled in,
only addresses are said as commands.

It imports only the standard library.
"""

import argparse
import json
import os
import re
import shlex
import sys
import typing

#: The core this module is bound to, set by the core's loader.
_core: typing.Any = None


# ── The chain ───────────────────────────────────────────────────────────────

#: The project on the board, found or created by its token, with all that
#: `project-create` needs, its key written to `.env` so the next call finds it.
PROJECT_CREATE_COMMAND = ("project-create --project-dir <dir> --name <name> --token <token> "
                          "--agent <agentId> --write-env")

#: A provider plan's window, with the figures only its reader knows.
QUOTA_LINE = ("quota --provider <provider> --plan <plan> --window <window> --used-percent "
              "<percent> --resets-at <ms> — a provider plan's windows, as reported")

#: For each verb, the lines its answer adds after the verb's own help, in
#: the order they are offered; the first `MAX_ADDED` the client has are
#: printed. A line is a command, then ` — ` and the few words that say when.
NEXT_STEPS = {
    # an agent: its checks and tiers, its run read back, the end of its work
    # (`register`, a run, a check and a gate first offer the session report
    # that is due, by what the board said of the caller's session:
    # `_crucible_caller.py`.)
    "register": ("check --agent <agentId> — check the code before a run",),
    "check": ("unit --agent <agentId> — the unit tier",
              "scope — what the scoped gate would run",
              "regression --agent <agentId> — the whole suite"),
    "lint": ("scope — what the scoped gate would run",),
    "test": ("unit --agent <agentId> — the unit tier",
             "run <event> — the run as the board filed it",
             "regression --agent <agentId> — the whole suite"),
    "unit": ("integration --agent <agentId> — the integration tier",
             "module --agent <agentId> — a declared module's suites"),
    "module": ("e2e --agent <agentId> — the end-to-end tier",
               "bdd --agent <agentId> — the behaviour tier"),
    "integration": ("regression --agent <agentId> — the whole suite",
                    "e2e --agent <agentId> — the end-to-end tier"),
    "e2e": ("bdd --agent <agentId> — the behaviour tier",
            "regression --agent <agentId> — the whole suite"),
    "bdd": ("regression --agent <agentId> — the whole suite",),
    "regression": ("auto-ingest --agent <agentId> --reports <dir> — reports a "
                   "runner wrote on its own",
                   "pre-merge-gate --agent <agentId> — the gate before the merge"),
    "auto-ingest": ("run <event> — the run as the board filed it",
                    "runs --cycle <id> — the runs filed"),
    # the session, reported by the agent itself
    "session-start": ("session-state --session <session> --agent <agentId> --state working — "
                      "or blocked",
                      "session-spend --session <session> --agent <agentId> --cost-usd <usd> — "
                      "the spend so far"),
    # (`session-state` follows the state it reported: `SESSION_STATE_STEPS`)
    "session-state": ("session-end --session <session> --agent <agentId> --end-state done — the "
                      "session's end, or abandoned",
                      "session-spend --session <session> --agent <agentId> --cost-usd <usd> — "
                      "the spend so far"),
    "session-spend": ("session-state --session <session> --agent <agentId> --state working — "
                      "or blocked",
                      "session-end --session <session> --agent <agentId> --end-state done — the "
                      "session's end, or abandoned"),
    "session-end": ("unregister --agent <agentId> — the end of the agent's work",),
    # a reader: the runs, the history, the landings, the indices, the facts
    "run": ("runs --cycle <id> — the runs filed",
            "history — the releases and what each shipped"),
    "runs": ("run <id> — one of them, by its event id",
             "history — the releases and what each shipped"),
    "history": ("activity — who did what, by CR, release or wave",
                "release-notes --release <release> — a release's notes"),
    "landings": ("project-meta — the project's facts",
                 "activity — who did what, by CR, release or wave"),
    "activity": (QUOTA_LINE,
                 "orchestrator-event --agent <agentId> --type <type> --text <text> "
                 "— a decision or an event to record"),
    "project-meta": (f"{PROJECT_CREATE_COMMAND} — the project on the "
                     "board, found or created by its token",
                     "plans — the open plans"),
    "quota": ("orchestrator-event --agent <agentId> --type <type> --text <text> "
              "— a decision or an event to record",),
    "orchestrator-event": (QUOTA_LINE,),
    "scope": ("pre-merge-gate --scope --agent <agentId> — the gate scoped by the change",),
    # an orchestrator with nothing under way: the queue, the release, a CR
    "next": ("release-propose --label <label> --target <date> — a release to plan",
             "queue — the CRs filed and their order"),
    "queue": ("next — the next CR to take",
              "release-propose --label <label> --target <date> — a release to plan"),
    "plans": ("landings — the closed plans and their merge commits",
              "runs --cycle <id> — the runs filed"),
    "cr-plan": ("plan-file --cr <cr> --cycle <label> --cycle-kind red-green — "
                "its plan",
                "cr-depends --cr <cr> --on <a,b,c> — what it waits on"),
    "cr-depends": ("cr-supersede --cr <cr> --by <cr> — when another CR replaces it",
                   "cr-void --cr <cr> --reason <reason> — only when it will never "
                   "be done"),
    "cr-supersede": ("queue — the CRs filed and their order",),
    "cr-void": ("queue — the CRs filed and their order",),
    "plan-file": ("cr-depends --cr <cr> --on <a,b,c> — what it waits on",
                  "plans — the open plans"),
    "plan-backfill": ("plans — the open plans",),
    "wave-sequence": ("cr-plan --cr <cr> --release <release> --wave <wave> --title <title> "
                      "— a CR into the wave",),
    "goal": ("queue — the CRs filed and the goals they serve",),
    # an orchestrator with a cycle active: its end, a cycle added or skipped,
    # a pause, the gate and what follows it, the CR's close
    "cycle-activate": ("register --agent <agentId> --role <role> --cycle <id> — "
                       "an agent bound to the cycle",
                       "checkpoint --cr <cr> — a pause, the plan kept"),
    "cycle-done": ("cycle-add <label> --plan <plan> --kind fix — one more cycle, a fix",
                   "pre-merge-gate --agent <agentId> --cycle <id> — the gate before "
                   "the merge"),
    "cycle-add": ("cycle-skip <id> --reason <reason> --cause <spec-design|gap-analysis> "
                  "--spec-ref <ref> — when the cycle is not needed",
                  "plan-backfill --wave <n> — only for a plan filed before the board "
                  "held plans"),
    "cycle-skip": ("cycle-add <label> --plan <plan> --kind fix — one more cycle, a fix",),
    "checkpoint": ("stop --agent <agentId> — stop for now, the plan kept",
                   "abort --user-approved --reason <reason> --cause "
                   "<spec-design|gap-analysis> --spec-ref <ref> — only when the user "
                   "ends the CR"),
    "stop": ("abort --user-approved --reason <reason> --cause <spec-design|gap-analysis> "
             "--spec-ref <ref> — only when the user ends the CR",),
    "pre-merge-gate": ("gate-report --outcome <outcome> --commit <sha> — the gate's "
                       "outcome, run elsewhere",
                       "cr-close --commit <sha> — the CR's close, once the gate passed"),
    "gate-report": ("gate-run --intent <intent> — the gate run by the board",),
    "gate-run": ("gate-respond --action <action> — a gate waiting on you",),
    "gate-respond": ("release-gate --release <release> — the release's gate",),
    "cr-close": ("milestone --type <type> --cr <cr> — a milestone to record",
                 "next — the next CR to take"),
    # a release: its gate, its notes, a stray record removed
    "release-propose": ("release-start --label <release> --commit <sha> — the "
                        "release under way",
                        "release-remove --label <release> — only for a stray record"),
    "release-start": ("release-gate --release <release> — the release's gate",
                      "release-notes --release <release> — its notes"),
    "release-gate": ("release-notes --release <release> — its notes",
                     "milestone --type <type> --label <release> — the release "
                     "recorded"),
    "release-notes": ("history — the releases and what each shipped",),
    "milestone": ("history — the releases and what each shipped",),
    "release-remove": ("history — the releases and what each shipped",),
}

#: What follows a `session-state` report, by the state it reported; a state
#: not here is followed by `NEXT_STEPS["session-state"]`.
SESSION_STATE_STEPS = {
    "working": ("session-spend --session <session> --agent <agentId> --cost-usd <usd> — the "
                "spend so far",
                "session-state --session <session> --agent <agentId> --state blocked — when the "
                "work waits on something"),
    "blocked": ("session-state --session <session> --agent <agentId> --state working — when the "
                "work goes on",
                "session-spend --session <session> --agent <agentId> --cost-usd <usd> — the "
                "spend so far"),
}

#: The line a refused answer names when nothing else is left to it: the read
#: that shows the state it was refused on. A verb not here names its own
#: `--help`.
REFUSAL_READS = {
    **dict.fromkeys(("cycle-activate", "cycle-done", "cycle-add", "cycle-skip",
                     "plan-file", "plan-backfill", "checkpoint", "stop", "abort",
                     "orchestrator-event", "cr-close"),
                    "plans — the open plans"),
    **dict.fromkeys(("cr-plan", "cr-depends", "cr-supersede", "cr-void",
                     "wave-sequence", "next"),
                    "queue — the CRs filed and their order"),
}

#: What a board refused for want of the project names: the project, created.
#: Any other read or write of the same board is refused for the same reason.
UNKNOWN_PROJECT_LINE = f"{PROJECT_CREATE_COMMAND} — the project on the board, by its token"

_UNKNOWN_PROJECT = re.compile(r"\bunknown project\b", re.I)

#: The chain lines that hold only once a gate passed: left out of the answer
#: of a gate that ran and failed.
_AFTER_A_PASS = frozenset({"cr-close"})

#: How many lines the chain adds to one answer, at most.
MAX_ADDED = 2

#: What the client adds for the commands it alone has (`add_next_steps`).
_CLIENT_STEPS = {}


def add_next_steps(table):
    """A client's own lines, `{verb: (line, ...)}`, offered before the
    fleet's for the same verb."""
    for verb, lines in table.items():
        _CLIENT_STEPS[verb] = tuple(lines) + tuple(
            line for line in _CLIENT_STEPS.get(verb, ()) if line not in lines)


#: The client's verbs, `{verb: subparser}`, as its parser holds them.
_CLIENT_VERBS = None


def note_client_verbs(choices):
    """Keep the client's verb list (the live `choices` of its top-level
    subparsers action, filled as the verbs are added)."""
    global _CLIENT_VERBS
    _CLIENT_VERBS = choices


#: Set when the client's parser refused the command line, or the project's
#: declaration was refused: the answer gains no chain.
_USAGE_REFUSED = False


def note_usage_refusal():
    """The command line, or the project's declaration, was refused as wrong:
    the answer names only what puts it right, with no chain after it."""
    global _USAGE_REFUSED
    _USAGE_REFUSED = True


def client_verbs():
    """The client's verbs, `{verb: subparser}`, or None before it has any."""
    return _CLIENT_VERBS


# ── The home view ───────────────────────────────────────────────────────────

def home_steps(axi):
    """What the home view (`status`) adds by the state it finds: a cycle
    active names its agents' registration, its end and its runs; plans with
    none active, the cycle to activate and the plans; a board with nothing
    open, the queue and the release. A board that could not be read, none."""
    if axi.get("filed") is None and not axi.get("plans"):
        return ()
    active = _first(row.get("activeCycleId") for row in _rows(axi.get("plans")))
    if active is not None:
        return (f"register --agent <agentId> --role <role> --cycle {active} — "
                f"an agent bound to the active cycle",
                f"cycle-done {active} — the orchestrator, when its work is done",
                f"runs --cycle {active} — its runs")
    if axi.get("plans"):
        return ("plans — the open plans",
                "register --agent <agentId> --role ORCHESTRATOR — the orchestrator")
    return ("queue — the CRs filed and their order",
            "release-propose --label <label> --target <date> — a release to plan")


#: The verbs whose answer adds nothing: their help is the contract's whole.
_NO_CHAIN = frozenset({"project-create"})


# ── What the answer holds ───────────────────────────────────────────────────

def _rows(value):
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def _scalar(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, str)) and str(value).strip():
        return str(value)
    return None


def _first(values):
    for value in values:
        value = _scalar(value)
        if value is not None:
            return value
    return None


#: What an envelope says in a field it has no value for: never filled in.
_NO_VALUE = frozenset({"unstated", "none"})


def held_values(axi):
    """`{slot kind: value}` for what `axi`, an answer, holds: `agent`,
    `active-cycle`, `pending-cycle`, `session`, `cr`, `release`, `plan`,
    `run`."""
    ctx = axi.get("context") if isinstance(axi.get("context"), dict) else {}
    verb = str(axi.get("verb") or "")
    ok = axi.get("ok") is True
    cycles = _rows(axi.get("cycles"))
    release = axi.get("release")
    proposal = axi.get("proposal")
    events = axi.get("events") if isinstance(axi.get("events"), list) else []
    found = {
        "agent": _first([axi.get("agent") if isinstance(axi.get("agent"), str) else None,
                         ctx.get("agentId")]),
        "active-cycle": _first([ctx.get("cycleId"), axi.get("cycleId")]
                               + [row.get("activeCycleId") for row in _rows(axi.get("plans"))]
                               + [row.get("id") for row in cycles
                                  if row.get("status") == "active"]
                               # the cycle just activated, or just done: the
                               # one its gate is bound to
                               + [axi.get("cycle")
                                  if verb in ("cycle-activate", "cycle-done") and ok
                                  else None]),
        # A plan just filed holds its cycles, every one of them pending.
        "pending-cycle": _first([row.get("id") for row in cycles
                                 if row.get("status") == "pending"
                                 or (verb == "plan-file" and ok and "status" not in row)]
                                + [axi.get("id") if verb == "cycle-add" and ok else None]),
        "session": axi.get("session") if isinstance(axi.get("session"), str) else None,
        "cr": _first([axi.get("cr") if isinstance(axi.get("cr"), str) else None,
                      ctx.get("cr")]),
        "release": _first([ctx.get("release"),
                           release.get("label") if isinstance(release, dict)
                           else release if isinstance(release, str) else None,
                           proposal.get("label") if isinstance(proposal, dict) else None,
                           axi.get("label") if verb.startswith("release-") else None]),
        "plan": _first([axi.get("planId"),
                        axi.get("plan") if verb.startswith("cycle-") else None]),
        "run": _first(e for e in events if isinstance(e, str)),
    }
    return {kind: value for kind, value in found.items()
            if value and value not in _NO_VALUE}


def slot_kind(verb, flag_or_dest):
    """What a slot of `verb` holds, by its flag or positional's dest: one of
    `held_values`' kinds, or None for what only the caller knows."""
    kinds = {"--agent": "agent", "--session": "session", "--cr": "cr",
             "--release": "release", "event_id": "run"}
    if flag_or_dest in kinds:
        return kinds[flag_or_dest]
    if flag_or_dest == "--label":
        return "release" if verb.startswith("release-") else None
    if flag_or_dest == "--cycle":
        return None if verb == "plan-file" else "active-cycle"
    if flag_or_dest == "--plan":
        return "plan" if verb == "cycle-add" else None
    if flag_or_dest == "--id":
        return "goal" if verb == GOAL_VERB else None
    if flag_or_dest == "cycle_id":
        return "pending-cycle" if verb == "cycle-activate" else "active-cycle"
    return None


# ── Server addresses, said as commands ──────────────────────────────────────

_METHOD_AND_PATH = re.compile(r"\b(GET|POST|PUT|PATCH|DELETE|HEAD)\s+\S*/")
_BARE_API_PATH = re.compile(r"(?<![\w.:\]\-])/api/v2/")


def names_address(text):
    """True when `text` tells its reader to call a server address: a method
    with a path, or a bare `/api/v2/` path. A whole URL said as a fact is
    not one."""
    return bool(_METHOD_AND_PATH.search(text) or _BARE_API_PATH.search(text))


#: A board help line that names an address, by what the address does, and
#: the client command that does it. A line no entry matches is left out.
ADDRESS_COMMANDS = (
    (re.compile(r"sessions/start"),
     "session-start --agent <agentId> --role <role> — start the agent's session"),
    (re.compile(r"agents/register"),
     "register --agent <agentId> --role <role> — register first, then send this again"),
    (re.compile(r"cycles/<id>.*active|active.*cycles/<id>"),
     "cycle-activate <id> — activate the cycle first"),
    (re.compile(r"plans/<planId>/cycles\b"),
     "cycle-add <label> --plan <plan> --kind fix — one more cycle on the plan"),
    (re.compile(r"plans/<planId>\s*\{\s*status\s*:\s*\"?closed"),
     "cr-close --commit <sha> — close the open plan first"),
    (re.compile(r"POST\s+/api/v2/projects\s*\{"),
     UNKNOWN_PROJECT_LINE),
)


def _address_command(line):
    for pattern, command in ADDRESS_COMMANDS:
        if pattern.search(line):
            return command
    return None


def plain_error(error):
    """`error` with the board's whole answer (`HTTP 409: {...}`) reduced to
    its own `error` words, when that answer names an address; any other
    error as it is."""
    if not isinstance(error, str) or not names_address(error):
        return error
    match = re.match(r"^(.*?HTTP \d+: )(\{.*\})\s*$", error, re.S)
    if match:
        try:
            body = json.loads(match.group(2))
        except ValueError:
            body = None
        if isinstance(body, dict) and isinstance(body.get("error"), str):
            return match.group(1) + body["error"]
    return error


_PLAIN_LINE_ERROR = re.compile(r" error=(.*)$", re.S)


def plain_line(line, error=None):
    """The plain line a client prints on stderr, its form as it was, its
    `error=` the envelope's `error` (`error`), else the line's own reduced
    to the board's words (`plain_error`): never the board's addresses or
    its help."""
    match = _PLAIN_LINE_ERROR.search(line)
    if match is None:
        return line
    said = error if isinstance(error, str) and error else plain_error(match.group(1))
    return line[:match.start(1)] + str(said)


#: Where a plain line says why it was refused: its `error=`, else what
#: follows `ERROR: `, else what follows the ` — ` of a line saying `ok=False`.
_LINE_REASONS = (_PLAIN_LINE_ERROR, re.compile(r"\bERROR: (.+)$", re.S),
                 re.compile(r"\bok=False\b.*? — (.+)$", re.S))


def said_why(ok, fields, line):
    """`fields`, a refusal's, with the `error` its plain `line` gives when
    they carry none or an empty one: every refusal of every verb says why in
    its `error`. Any other answer's as they are."""
    if ok is not False or str(fields.get("error") or "").strip() or not line:
        return fields
    for pattern in _LINE_REASONS:
        match = pattern.search(line)
        if match and match.group(1).strip():
            return {**fields, "error": match.group(1).strip()}
    return fields


def refusal_words(answer):
    """`{error: the board's words}` when `answer`, the board's, refused;
    `{}` when it did not."""
    if answer.get("ok"):
        return {}
    return {"error": answer.get("error") or "the board refused the call"}


def close_refusal(answer, agent):
    """What `cr-close` says when the board refused to close the plan: the
    board's words as `error`, and what puts it right, `cycle-done` of the
    first cycle still open with the caller's id; with none named, no line of
    its own, so the refusal's read (`plans`) follows."""
    open_cycles = [c for c in answer.get("openCycles") or [] if c is not None]
    words = f"cycle-done {shell_word(open_cycles[0])}" if open_cycles else None
    if words and agent:
        words += f" {shell_option('--agent', agent)}"
    return {"error": answer.get("error") or "the board refused to close the plan",
            "help": [f"{words} — the cycle still open, then cr-close again"] if words else []}


# ── Filling a command ───────────────────────────────────────────────────────

_PLACEHOLDER = re.compile(r"<[^<>]+>")


def _takes_value(action):
    return action is not None and action.nargs != 0


def _positionals(subparser):
    return [a for a in subparser._actions
            if not a.option_strings and a.nargs != "..." and a.dest != "help"]


#: The slots a placeholder is filled in from the call itself when the
#: answer does not hold them: the role an agent registered under.
_FROM_THE_CALL = ("--role",)


#: A value that runs as it stands in a command without quotes.
_PLAIN_WORD = re.compile(r"[\w.:/@+,=%-]+")


def shell_word(value):
    """`value` as one word a POSIX shell gives back as it is: bare when it
    is one plain word, else quoted. The one way every value a line is given
    is quoted, wherever the line is made."""
    value = str(value)
    return value if _PLAIN_WORD.fullmatch(value) else shlex.quote(value)


def shell_option(flag, value):
    """`flag` with `value`, for a shell: `--flag value`, or `--flag=value`
    when the value begins with a dash, which a parser would read as an
    option of its own."""
    word = shell_word(value)
    return f"{flag}={word}" if str(value).startswith("-") else f"{flag} {word}"


def _fill(word, kind, held, given):
    """`word` with its placeholder replaced by the held value of `kind`, or
    by `given` (what the call itself was given for that slot, `_FROM_THE_CALL`
    only)."""
    if not _PLACEHOLDER.search(word):
        return word
    value = held.get(kind) if kind else None
    value = value or given
    if not value:
        return word
    value = str(value)
    if _PLACEHOLDER.fullmatch(word) and not _PLACEHOLDER.fullmatch(value):
        # A value that is not one plain word is quoted, so the line runs as
        # it stands; a placeholder stands as one.
        value = shell_word(value)
    return _PLACEHOLDER.sub(lambda _m: value, word, count=1)


def _filled_option(flag, word, kind, held, given):
    """The words of `flag` with its value `word` filled in: one word,
    `flag=value`, when the value begins with a dash (`shell_option`)."""
    value = _fill(word, kind, held, given)
    if value.startswith("-") and value != word:
        return [f"{flag}={value}"]
    return [flag, value]


def fix_command(text, verbs, held, call_options, own=True, needs=True):
    """`text`, which begins with a command of `verbs`, with what the answer
    holds filled in, the options it requires added and, with `needs`, what
    the board needs of it (`_board_needs`), and, in a line of this module's
    own (`own`), the flags its verb does not take left out; the prose after
    the command as it was. A line the verb or the board wrote keeps every
    word it was given, its placeholders filled."""
    words = _shell_words(text)
    verb = words[0]
    subparser = verbs.get(verb)
    if subparser is None:
        return text
    options = subparser._option_string_actions
    positionals = _positionals(subparser)
    kept = [verb]
    i, p = 1, 0
    while i < len(words):
        word = words[i]
        if word.startswith("--"):
            flag, eq, value = word.partition("=")
            action = options.get(flag)
            has_value = (not eq and _takes_value(action) and i + 1 < len(words)
                         and not words[i + 1].startswith("--"))
            if action is None and not own:
                kept.append(word)
                i += 1
                continue
            if action is None:
                if not eq and i + 1 < len(words) and _PLACEHOLDER.fullmatch(
                        words[i + 1].strip("\"'")):
                    i += 1
                i += 1
                continue
            kind = slot_kind(verb, flag)
            given = call_options.get(flag) if flag in _FROM_THE_CALL else None
            if own and _unknown_agent(verb, flag, words, i, eq, held):
                # A session named by its id needs no agent: the agent left
                # out when the answer does not hold it.
                i += 1 if eq else 2
                continue
            if eq:
                kept.append(f"{flag}={_fill(value, kind, held, given)}")
            elif has_value:
                kept += _filled_option(flag, words[i + 1], kind, held, given)
                i += 1
            else:
                kept.append(word)
        elif p < len(positionals) and word:
            kept.append(_fill(word, slot_kind(verb, positionals[p].dest), held, None))
            p += 1
        else:
            break
        i += 1
    rest = words[i:]
    if rest and rest[0] and not any(w.startswith("--") or _PLACEHOLDER.search(w)
                                    for w in words[1:i]):
        # Words follow a verb that carries no option and no placeholder:
        # prose ("check the Crucible server ...", "cycle-skip is ..."),
        # never a command to complete.
        return text
    given = {w.split("=", 1)[0] for w in kept[1:] if w.startswith("--")}
    if "--help" in given:
        # `<verb> --help` reads the verb's help: it requires nothing.
        return " ".join(kept + rest)
    for action in subparser._actions:
        if (action.option_strings and action.required
                and not given.intersection(action.option_strings)):
            flag = action.option_strings[0]
            placeholder = f"<{action.dest.replace('_', '-')}>"
            kept += _filled_option(flag, placeholder, slot_kind(verb, flag), held,
                                   call_options.get(flag) if flag in _FROM_THE_CALL
                                   else None)
            given.add(flag)
    for flag, value in _board_needs(verb, subparser, given) if needs else ():
        kept += _filled_option(flag, value, slot_kind(verb, flag), held, None)
    return " ".join(kept + rest)


#: The verbs that read the board and answer without a caller's id on every
#: client: a line naming one gains no `--agent`. The home view (`status`) takes
#: its caller at the top level (`--agent <id>`).
READS = frozenset({"status", "queue", "next", "plans", "history", "runs", "run",
                   "landings", "activity", "release-notes"})

#: The command that keeps a project's goals: a read alone or by `--id`, the
#: orchestrator's write with any of these flags.
GOAL_VERB = "goal"
GOAL_WRITE_FLAGS = frozenset({"--promise", "--under", "--withdraw"})


def _flags(words):
    """The flags `words` give, each without its `=value`."""
    return {str(w).split("=", 1)[0] for w in words if str(w).startswith("--")}


def is_read(verb, flags=()):
    """True when `verb`, given `flags`, reads the board and needs no caller's
    id: a verb of `READS`, or `goal` with none of its write flags."""
    return verb in READS or (verb == GOAL_VERB and not GOAL_WRITE_FLAGS & set(flags))


def orchestrators(verb, flags=()):
    """True when `verb`, given `flags`, is a call only an orchestrator
    makes: a verb of `_ORCHESTRATOR_CALLS`, or a write of `goal`."""
    return verb in _ORCHESTRATOR_CALLS or (verb == GOAL_VERB
                                           and bool(GOAL_WRITE_FLAGS & set(flags)))


# ── The doors to `goal` ──────────────────────────────────────────────────────────
#
# Only where a goal is named: the queue where a CR names one, `cr-plan` when
# the goal it declared is not registered, a listing with goals nobody
# registered. A project without goals sees none of it.

#: The listing, offered where a goal is named.
GOAL_LISTING_LINE = "goal — the goals the CRs serve: what each promises and what belongs under it"


def goal_registering_line(goal):
    """The line that registers `goal`: its promise, under the caller's id."""
    return (f"goal {shell_option('--id', goal)} --promise \"<words>\" --agent <agentId> "
            f"— register its promise, and what belongs under it with --under")


def goal_read_line(goal):
    """The line that reads `goal` whole, with its journal."""
    return f"goal {shell_option('--id', goal)} — the goal and its journal"


def queue_goal_lines(rows):
    """The queue's door: the listing, when any of its CRs `rows` names a
    goal; none otherwise."""
    return [GOAL_LISTING_LINE] if any(isinstance(r, dict) and r.get("goal")
                                      for r in rows or []) else []


def cr_plan_goal_lines(project_key, goal):
    """`cr-plan`'s door, for the `goal` it declared: its registering, when
    one bounded read (no part of the call) says nobody registered it; none
    when it is registered or the read was not answered."""
    if _core is None or not isinstance(goal, str) or not goal or not project_key:
        return []
    try:
        base = _core.resolve_base_url()
    except (_core.BoardUndeclared, OSError, ValueError):
        return []
    answer = _core._CALLER._get(base, _core.goal_path(project_key, goal),
                                _core.PREFLIGHT_TIMEOUT_S)
    held = (answer or {}).get("goal")
    if not isinstance(held, dict) or held.get("promise") is not None:
        return []
    return [goal_registering_line(goal)]

#: What the board needs of a verb that its parser does not require:
#: `{verb: ((the flags, any one of which will do), the value a line gives)}`.
BOARD_NEEDS = {
    "plan-file": (("--cycle-kind",), "red-green"),
    "activity": (("--cr", "--release"), "<cr>"),
}


def _board_needs(verb, subparser, given):
    """`[(flag, value)]` a line of `verb` adds to what it `given`, beyond
    its parser's required options: what the board needs (`BOARD_NEEDS`),
    and the caller's `--agent` wherever the verb takes one (a session named
    by its id needs none)."""
    needs = []
    flags, value = BOARD_NEEDS.get(verb, ((), None))
    if flags and not given.intersection(flags):
        needs.append((flags[0], value))
    # A read answers without a caller's id, on every client, even where a
    # client's common flags give it `--agent` (`READS`).
    takes_agent = "--agent" in subparser._option_string_actions and not is_read(verb, given)
    if takes_agent and "--agent" not in given and not (
            verb in _SESSION_COMMANDS and "--session" in given):
        needs.append(("--agent", "<agentId>"))
    return needs


def _shell_words(text):
    """`text` split at each space, as written, a quoted part of a word kept
    whole with its spaces: a value `shell_word` quoted stays one word, and
    so does a placeholder of several words (`<path or id>`)."""
    words, word, quote = [], "", None
    for ch in text:
        if ch == " " and quote is None:
            words.append(word)
            word = ""
            continue
        word += ch
        if ch == quote:
            quote = None
        elif quote is None and (ch in "'\"" or (ch == "<" and word == "<"
                                                  and ">" in text)):
            quote = ">" if ch == "<" else ch
    return [*words, word]


def _unknown_agent(verb, flag, words, i, eq, held):
    """True for the `--agent <agentId>` of a session command the answer
    holds no agent for, the session named by its id beside it."""
    return (verb in _SESSION_COMMANDS and flag == "--agent" and not eq
            and "--session" in words and not held.get("agent")
            and i + 1 < len(words) and bool(_PLACEHOLDER.fullmatch(words[i + 1])))


def _fix_part(part, verbs, held, call_options, own, quoted=False):
    stripped = part.lstrip()
    first = stripped.split(" ", 1)[0]
    if first in verbs:
        # One word alone in backquotes names a thing (a verb, a target of the
        # same name), and gains only what its parser requires.
        alone = quoted and " " not in stripped.strip()
        return part[:len(part) - len(stripped)] + fix_command(
            stripped, verbs, held, call_options, own, needs=not alone)
    return part


def fix_line(line, verbs, held, call_options, own=True):
    """Every command `line` names, filled and completed (`fix_command`): the
    line up to its ` — `, or what follows a `: ` in it, and each part in
    parentheses or backquotes."""
    head, dash, tail = line.partition(" — ")
    fixed = fix_command(head, verbs, held, call_options, own) \
        if head.split(" ", 1)[0] in verbs else head
    if fixed != head:
        head = fixed
    else:
        # Words that begin with a verb ("run the gate …: pre-merge-gate …")
        # are prose: the command is what follows a `: `.
        match = re.search(r"[:;] (.+)$", head)
        if match:
            head = head[:match.start(1)] + _fix_part(match.group(1), verbs, held,
                                                     call_options, own)
    line = head + dash + tail
    line = re.sub(r"\(([^()]*)\)",
                  lambda m: "(" + _fix_part(m.group(1), verbs, held, call_options,
                                            own) + ")",
                  line)
    return re.sub(r"`([^`]*)`",
                  lambda m: "`" + _fix_part(m.group(1), verbs, held, call_options,
                                            own, quoted=True) + "`",
                  line)


# ── The call just made ──────────────────────────────────────────────────────

#: Options a caller adds to every call that say nothing of what it asks.
_SETTING_OPTIONS = ("--project-dir", "--format")


def call_words(argv):
    """The words of the call just made, the verb first, without the options
    that only set where and how it answers (`--project-dir`, `--format`);
    the home view is `status`."""
    words, skip = [], False
    for word in argv:
        if skip:
            skip = False
            continue
        if word in _SETTING_OPTIONS:
            skip = True
            continue
        if word.split("=", 1)[0] in _SETTING_OPTIONS:
            continue
        words.append(word)
    return words or ["status"]


def call_options(words):
    """`{flag: value}` the call was given."""
    found = {}
    for i, word in enumerate(words):
        if word.startswith("--"):
            flag, eq, value = word.partition("=")
            if eq:
                found[flag] = value
            elif i + 1 < len(words) and not words[i + 1].startswith("--"):
                found[flag] = words[i + 1]
    return found


def _head_words(line):
    return line.partition(" — ")[0].split()


def _without_agent(words):
    out, skip = [], False
    for word in words:
        if skip:
            skip = False
        elif word == "--agent":
            skip = True
        elif not word.startswith("--agent="):
            out.append(word)
    return out


def repeats_call(line, called, strict=False):
    """True when `line` names the call just made with the same arguments,
    the caller's `--agent` aside (a caller gives it to every call). With
    `strict` (a line the verb or the board wrote, read before it is filled
    in), the arguments are the same word for word, or the line is the bare
    verb of a call given only its agent: a line asking to run the call again
    once something is put right (`lint --agent <agentId>` after a failing
    lint) is kept."""
    words = _head_words(line)
    if not words or words[0] != called[0]:
        return False
    if strict:
        return (sorted(words[1:]) == sorted(called[1:])
                or (len(words) == 1 and not _without_agent(called[1:])))
    return sorted(_without_agent(words[1:])) == sorted(_without_agent(called[1:]))


# ── The answer, completed ───────────────────────────────────────────────────

#: What a busy board's answer says: it kept nothing, so the call is sent
#: again. Never a check of whether the board runs: it answered.
BUSY_LINE = "the board was busy and kept nothing: send this again in a moment"

_BUSY = re.compile(r"\bthe board was busy\b")
_UNREACHED = ("connection failed", "request timed out", "connection lost")


def _told(axi):
    texts = [str(axi.get("error") or "")]
    texts += [str(w.get("detail") or "") for w in axi.get("warnings") or []
              if isinstance(w, dict)]
    return " ".join(texts)


#: A board help line about the request's wire form (its body), which a
#: client's caller never writes: left out with the address it goes with.
_WIRE_TALK = re.compile(r"\bin the body\b")


#: The verbs only an orchestrator calls: the registration a refusal of one
#: asks for first is the orchestrator's.
_ORCHESTRATOR_CALLS = frozenset({
    "release-propose", "release-start", "release-gate", "release-remove",
    "cr-plan", "cr-depends", "cr-supersede", "cr-void", "wave-sequence",
    "plan-file", "plan-backfill", "cycle-activate", "cycle-done", "cycle-add",
    "cycle-skip", "checkpoint", "stop", "abort", "cr-close", "milestone",
    "orchestrator-event"})


def _translated(lines, verbs, verb="", flags=()):
    """`lines` with each line that names a server address said as the
    command that does it, or left out; each command once. Answers
    `(lines, own)`, `own` the lines this module wrote. Once an address is
    said as a command, the board's lines around it that name no command
    (what the address was for) go with it. The registration a refusal of an
    orchestrator's `verb` asks for is under the role ORCHESTRATOR."""
    out, own = [], set()
    for line in lines:
        if _WIRE_TALK.search(line):
            continue
        if names_address(line):
            line = _address_command(line)
            if line is None:
                continue
            if orchestrators(verb, flags) and line.startswith("register "):
                line = line.replace("--role <role>", "--role ORCHESTRATOR", 1)
            own.add(line)
        if line not in out:
            out.append(line)
    if own and verbs:
        out = [line for line in out if line in own or _names_a_command(line, verbs)]
    return out, own


def _names_a_command(line, verbs):
    head = line.partition(" — ")[0]
    parts = [head] + re.findall(r"[:;] (.+)$", head)
    parts += re.findall(r"\(([^()]*)\)", line) + re.findall(r"`([^`]*)`", line)
    return any(part.strip().split(" ", 1)[0] in verbs for part in parts if part.strip())


def _named_verbs(lines, verbs):
    return {words[0] for words in (_head_words(line) for line in lines)
            if words and words[0] in verbs}


def filed(axi):
    """True when the answer filed something: a run (its events, or the run
    itself, its figures stated), whatever its tests said. A run block whose
    every figure is null is a run the board did not file."""
    events = axi.get("events")
    run = axi.get("run")
    return bool(isinstance(events, list) and events) or (
        isinstance(run, dict) and any(value is not None for value in run.values()))


#: The commands that follow a run the board filed: its read, the tiers, the
#: gate, the end of the cycle or the CR, and the state they move. A run the
#: board did not file offers none of them (`_unfiled_run_lines`).
_AFTER_A_FILED_RUN = frozenset({"run", "runs", "unit", "module", "integration", "e2e",
                                "bdd", "regression", "pre-merge-gate", "cycle-done",
                                "cr-close", "status"})


def _unfiled_run_lines(axi, lines, verbs):
    """`lines`, less those naming what follows a filed run, when `axi` is a
    run's answer the board filed nothing for (refused, busy, lost or never
    reached), whether its tests passed or failed; any other answer's as they
    are."""
    if not (refused(axi) and isinstance(axi.get("run"), dict)):
        return lines
    return [line for line in lines
            if not (_names_command(line, verbs) and _head_words(line)[0] in _AFTER_A_FILED_RUN)]


def refused(axi):
    """True when the answer is a refusal: `ok` false and nothing filed. A run
    filed that failed its tests, or a gate that ran and failed, is none."""
    return axi.get("ok") is False and not filed(axi)


def chain_lines(verb, axi, verbs, present, called):
    """The lines the chain adds to `verb`'s answer: the client's own, then
    the fleet's, each naming a command the client has that the answer does
    not name yet and that is not the call just made; `MAX_ADDED` at most.
    A refusal gains none (`refused`); an answer that filed and failed keeps
    them, less those that hold only once a gate passed (`_AFTER_A_PASS`).
    `cycle-done` with a later cycle still to run gains none: what follows it
    is that cycle. A tier the project declares no target for is left out,
    but in `scope`'s answer, which names every tier (`_tiers_line`)."""
    if refused(axi) and (verb == "scope" or (verb == "pre-merge-gate" and "--scope" in called)):
        # A project that cannot be scoped still has its tiers; `scope` refuses
        # as the scoped gate does, with the same help.
        return [line for line in [_tiers_line(verbs)] if line]
    if verb in _NO_CHAIN or refused(axi):
        return []
    held = held_values(axi)
    if verb == "cycle-done" and ("pending-cycle" in held or any(
            _head_words(line)[:1] == ["cycle-activate"] for line in present)):
        return []
    offered, same_verb = _offered(verb, axi, called)
    named = _named_verbs(present, verbs)
    added = []
    for line in offered:
        words = _head_words(line)
        if not words or words[0] not in verbs or words[0] in named or (
                words[0] == verb and line not in same_verb):
            continue
        if (axi.get("ok") is False and words[0] in _AFTER_A_PASS) or \
                _undeclared_tier(line, verbs):
            continue
        added.append(line)
        named.add(words[0])
        if len(added) >= MAX_ADDED:
            break
    if verb == "scope" and len(added) < MAX_ADDED and _tiers_line(verbs):
        added.append(_tiers_line(verbs))
    return added


#: The verb of the gate a CR closes on.
_GATE = "pre-merge-gate"

#: The statuses of a cycle that is still to run or running.
_UNDONE = ("pending", "active")


def _after_a_passing_gate(verb, axi, lines, verbs, called):
    """`lines`, a passing gate's, with its `cycle-done <id>` said by the
    state of the gate's cycle: `cycle-done <that id>` while it is active;
    the CR's `cr-close` in its place once it is done and its plan holds no
    other cycle to run. The cycle is the call's `--cycle`, else the binding
    its pre-flight read; its state and CR are read once, within a bound
    (`_gate_cycle_plan`). Any other answer's lines as they are."""
    at = next((i for i, line in enumerate(lines)
               if _head_words(line)[:1] == ["cycle-done"]), None)
    if verb != _GATE or axi.get("ok") is not True or at is None or "cr-close" not in verbs:
        return lines
    cycle = call_options(called).get("--cycle")
    if cycle is None and _core is not None:
        cycle = _core._bound_cycle_id(_core.preflight_agents,
                                      call_options(called).get("--agent"))[1]
    plan = _gate_cycle_plan(axi, cycle) if cycle is not None else None
    if plan is None:
        return lines
    states = {str(c.get("id")): c.get("status") for c in _rows(plan.get("cycles"))}
    if states.get(str(cycle)) == "active":
        lines[at] = f"cycle-done {shell_word(cycle)}"
    elif plan.get("cr") and not any(status in _UNDONE for status in states.values()):
        lines[at] = (f"cr-close --commit <sha> --cr {shell_word(plan['cr'])} — the CR's "
                     f"close, on this gate")
    return lines


def _gate_cycle_plan(axi, cycle):
    """The open plan holding `cycle`, read from the board within the
    pre-flight's bound, the read no part of the call; None when it is not
    answered or holds no such cycle."""
    key = (axi.get("context") or {}).get("projectKey") if isinstance(
        axi.get("context"), dict) else None
    if _core is None or not key:
        return None
    try:
        base = _core.resolve_base_url()
    except (_core.BoardUndeclared, OSError, ValueError):
        return None
    answer = _core._CALLER._get(
        base, f"{_core.plans_path(key)}?status={_core.PLANS_STATUS_OPEN}",
        _core.PREFLIGHT_TIMEOUT_S)
    return next((plan for plan in _rows((answer or {}).get("plans"))
                 if any(str(c.get("id")) == str(cycle) for c in _rows(plan.get("cycles")))),
                None)


def _tiers_line(verbs):
    """One line naming each tier the client has, whatever the project
    declares: where each is found, its run refused until its target is
    declared. None for a client with no tiers."""
    tiers = [tier for tier in (_core.TIER_MEANINGS if _core is not None else ())
             if tier in verbs]
    if not tiers:
        return None
    return ("a tier by itself, where its target is declared: "
            + ", ".join(f"`{tier} --agent <agentId>`" for tier in tiers))


def _offered(verb, axi, called):
    """`(lines offered after verb's answer, in order; those of them that may
    name the verb itself)`: the session report that is due first, then the
    home view's by the state it found, a state report's by the state it
    reported, or the client's and the fleet's for the verb."""
    state = call_options(called).get("--state", "") if verb == "session-state" else ""
    same_verb = SESSION_STATE_STEPS.get(state, ())
    if _is_home(verb, called):
        return tuple(home_steps(axi)), ()
    offered = same_verb or (tuple(_CLIENT_STEPS.get(verb, ()))
                            + tuple(NEXT_STEPS.get(verb, ())))
    due = _core._CALLER.due_line(verb) if _core is not None else None
    return ((due,) if due else ()) + tuple(offered), same_verb


def _is_home(verb, called):
    """True for the home view: the client called with no verb, given an id
    (`--agent <id>`) or nothing."""
    return verb == "status" and (called == ["status"] or called[0].startswith("-"))


def refusal_read(axi, verbs, called):
    """The one line a refusal left with no help names: the project created
    when the board does not know it, else the read that shows the state the
    call was refused on (`REFUSAL_READS`), else the verb's own `--help`.
    None when the client has neither."""
    verb = called[0] if called[0] in verbs else str(axi.get("verb") or "")
    if _UNKNOWN_PROJECT.search(str(axi.get("error") or "")) and "project-create" in verbs:
        return UNKNOWN_PROJECT_LINE
    line = REFUSAL_READS.get(verb)
    if line and _head_words(line)[0] in verbs:
        return line
    return f"{verb} --help" if verbs.get(verb) is not None else None


def _chains(axi, verbs, told, called):
    """True when the chain is added to this answer: the client's verbs are
    known, the board was reached, `--fields` did not narrow `help` away, and
    the command line was not refused as wrong by the parser or its
    declaration, but `scope`'s: a project that cannot be scoped still has
    its tiers."""
    narrowed = "help" not in axi and any(
        word == "--fields" or word.startswith("--fields=") for word in called)
    return bool(verbs) and not any(word in told for word in _UNREACHED) and not (
        narrowed or (_USAGE_REFUSED and called[:1] != ["scope"]
                     and not (called[:1] == ["pre-merge-gate"] and "--scope" in called)))


def completed_lines(axi, verbs, called):
    """The `help` lines `axi` answers with, completed: see `complete_help`."""
    told = _told(axi)
    if _BUSY.search(told):
        return [BUSY_LINE]
    # The verb called, not the verb answering: `plans` answers as `status`
    # does, and is followed by what follows `plans`.
    verb = called[0] if called[0] in verbs else str(axi.get("verb") or "")
    lines, own = _translated([str(line) for line in axi.get("help") or []], verbs,
                             verb, _flags(called))
    lines = [line for line in lines if line in own or not repeats_call(line, called, True)]
    lines = _unfiled_run_lines(axi, _after_a_passing_gate(verb, axi, lines, verbs, called),
                               verbs)
    if _chains(axi, verbs, told, called):
        chain = chain_lines(verb, axi, verbs, lines, called)
        if not lines and not chain and refused(axi):
            chain = [line for line in [refusal_read(axi, verbs, called)] if line]
        lines += chain
        own.update(chain)
        due = _home_due(verb, axi, called)
        if due:
            lines.insert(0, due)
            own.add(due)
    if not verbs:
        return lines
    fixed = _filled(lines, own, verb, axi, verbs, called)
    lines = [line for line, mine in fixed if not (mine and repeats_call(line, called))
             and (verb == "scope" or refused(axi) or not _undeclared_tier(line, verbs))]
    if not lines and "help" in axi and verbs.get(str(axi.get("verb"))) is not None:
        lines = [f"{axi.get('verb')} --help"]
    return _without_session_reports(lines)


#: The commands that report a session, which no answer names when a
#: dispatcher reports it.
_SESSION_COMMANDS = ("session-start", "session-state", "session-spend", "session-end")


def _undeclared_tier(line, verbs):
    """True when `line` names a tier the project declares no target for: its
    run would be refused as undeclared. The declaration is read as the run
    reads it, from the tier verb's defaults and the call's project folder."""
    words = _head_words(line)
    subparser = verbs.get(words[0]) if words else None
    if subparser is None or _core is None:
        return False
    surface = subparser._defaults.get("tier_surface")
    if surface is None:
        return False
    # A tier its client wires runs without a declaration; one it does not is
    # the declared run's (`declared_tier_run`), which reads it first.
    unwired = getattr(subparser._defaults.get("func"), "__name__", "") == "_run_declared_tier"
    if surface.runnable is None and not unwired:
        return False
    args = _core._CALLER.called_args()
    tier_args = argparse.Namespace(**{a.dest: a.default for a in subparser._actions
                                      if a.dest != "help"})
    tier_args.project_dir = getattr(args, "project_dir", None)
    try:
        if surface.runnable is not None:
            return words[0] not in surface.runnable(tier_args)
        # The suites the project declares, as the gate reads them: no request.
        declared = surface.suites(tier_args, surface) if surface.suites else ()
        target = _core.declared_target_name(surface, words[0])
        return not any(str(entry[0]) in (target, words[0])
                       or str(entry[0]).startswith(f"{target}/") for entry in declared or ())
    except Exception:  # noqa: BLE001 — a declaration its run would refuse is not offered
        return True


def _home_due(verb, axi, called):
    """The report that is due, which the home view given an id begins with;
    None for any other answer, or when none is due."""
    if _core is None or not _is_home(verb, called) or refused(axi):
        return None
    return _core._CALLER.due_line(verb)


def _without_session_reports(lines):
    """`lines`, less those naming a session command when a dispatcher
    reports the session (`CRUCIBLE_SESSION_WRITER=dispatcher`)."""
    if _core is None or not _core._CALLER.dispatcher_reports():
        return lines
    return [line for line in lines
            if not _head_words(line)[:1] or _head_words(line)[0] not in _SESSION_COMMANDS]


def _filled(lines, own, verb, axi, verbs, called):
    """`[(line filled in, line is the module's own)]` for `lines`. A line
    takes the call's `--agent` when the answer holds none; a command that is
    the orchestrator's, offered to an agent of another role, takes the
    orchestrator's (`orchestrator_for`) and says whose it is."""
    held, options = held_values(axi), call_options(called)
    callers = {**held, "agent": held.get("agent") or options.get("--agent")}
    orchestrator = orchestrator_for(verb, options, _flags(called)) if callers["agent"] else None
    filled = []
    for line in lines:
        mine, values = line in own, callers
        line = _the_call_less(line, verbs, called)
        if orchestrator and _head_words(line)[:1] and \
                orchestrators(_head_words(line)[0], _flags(_head_words(line))):
            values = {**callers, "agent": orchestrator}
            line = _said_to_be_the_orchestrators(line)
        filled.append((fix_line(line, verbs, values, options, mine), mine))
    return filled


#: A line that says to drop one of the call's options, and names the command
#: to run without it after a colon ("or drop --scope to run the full gate:
#: pre-merge-gate --agent <agentId>").
_DROP = re.compile(r"\bdrop (--[\w-]+)\b[^:]*: (\S+)")


def _the_call_less(line, verbs, called):
    """`line`, when it says to drop one of the options the call was given
    and names the command that runs without it, with each other option of
    the call that command's verb takes and does not name yet: the call
    itself, less that option. Any other line as it is."""
    head, dash, tail = line.partition(" — ")
    match = _DROP.search(head)
    if match is None or match.group(1) not in called:
        return line
    dropped, verb = match.groups()
    target, own = verbs.get(verb), verbs.get(called[0])
    if target is None or own is None:
        return line
    named = {w.split("=", 1)[0] for w in _shell_words(head[match.start(2):])}
    words, added, i = called[1:], [], 0
    while i < len(words):
        flag, eq, _value = words[i].partition("=")
        action = own._option_string_actions.get(flag)
        takes = not eq and _takes_value(action) and i + 1 < len(words)
        group = words[i:i + 2] if takes else words[i:i + 1]
        i += len(group)
        if (flag.startswith("--") and flag != dropped and flag not in named
                and flag in target._option_string_actions):
            added.append(shell_option(flag, group[1]) if takes else group[0])
    return " ".join([head, *added]) + dash + tail


#: The variable that names the project's orchestrator by its agent id.
ORCHESTRATOR_VARIABLE = "WORKFLOW_ORCHESTRATOR"


def orchestrator_for(verb, options, flags=()):
    """The `--agent` of an orchestrator's command in the answer to `verb`:
    None (the caller's own) when the caller acts as the orchestrator or the
    board holds no role for it; for an agent of another role, the
    orchestrator's id (`WORKFLOW_ORCHESTRATOR`), or `<orchestrator>` where
    it is not set. The role is what the call or the reads it made already
    hold: its `--role`, its session, its registration."""
    role = options.get("--role") or (
        (_core._CALLER._registered_role(_core.preflight_agents, options.get("--agent"))
         or _core._CALLER.caller_role(verb)) if _core is not None else None)
    # Who calls an orchestrator's verb, or reports its plan's quota, acts as
    # the orchestrator: its own id runs as printed.
    if orchestrators(verb, set(flags) | set(options)) or verb == "quota" \
            or role in (None, "ORCHESTRATOR"):
        # A caller the board holds no role for may be the orchestrator: its
        # own id runs as printed if it is, and is refused if it is not.
        return None
    return os.environ.get(ORCHESTRATOR_VARIABLE, "").strip() or "<orchestrator>"


def _said_to_be_the_orchestrators(line):
    head, dash, tail = line.partition(" — ")
    if "orchestrator" in tail.lower():
        return line
    return f"{head} — the orchestrator's" + (f": {tail}" if dash else "")


# ── What helps after a failure ─────────────────────────────────────────────
#
# The one place that decides it, from what the transport saw of the call's
# requests (`resend` and the class of each): "check the Crucible server is
# running" only when the board was never reached; busy, the same call again;
# refused with no help of the board's, a read or the verb's `--help`; sent
# with no answer, first the read that shows whether it was stored.

#: A line telling its reader to check whether the board runs.
_CHECK_IT_RUNS = re.compile(r"\bcheck (?:that )?the (?:Crucible server|board) is "
                            r"(?:running|reachable)", re.I)

#: The home view given the caller's id: its `caller` shows the session.
_HOME_READ = "--agent <agentId> — the home view: its caller shows the session, if this was stored"
_PLANS_READ = "plans — the open plans and their cycles: this change shows there if it was stored"
_LANDINGS_READ = "landings — what landed: this shows there if it was stored"
_RUNS_READ = "runs --cycle <id> — the runs filed: this one shows there if it was stored"

#: The read whose answer shows whether a write whose answer was lost was
#: stored, by the verb that wrote. Each was tried on a real board.
LOST_WRITE_READS = {
    **dict.fromkeys(("session-start", "session-state", "session-spend", "session-end"),
                    _HOME_READ),
    **dict.fromkeys(("plan-file", "cycle-activate", "cycle-done", "cycle-add",
                     "cycle-skip"), _PLANS_READ),
    "cr-close": _LANDINGS_READ,
    "milestone": _LANDINGS_READ,
    "release-start": "history — the releases: this one reads as started if it was stored",
    "project-meta": "project-meta — the project's facts: this one shows if it was stored",
    GOAL_VERB: "goal --id <goal> — the goal and its journal: this change shows there if it "
               "was stored",
    **dict.fromkeys(("test", "auto-ingest", "ingest", "unit", "integration", "module",
                     "e2e", "bdd", "regression"), _RUNS_READ),
}

#: The writes no command shows stored, and what the answer says instead.
UNSHOWN_WRITES = ("orchestrator-event", "release-propose", "gate-report")
UNSHOWN_LINE = ("no command shows whether this was stored: look for it on the "
                "project's page of the board before sending it again")


def after_a_failure(axi, word, classes, board_helped=False, argv=None):
    """`axi`, a refused answer whose call is `word` to send again
    (`resend`), its `help` saying what helps, from `classes`: what the
    transport saw of each of the call's requests, and `board_helped`, whether
    a refusal of the board's carried its own help. An answer that is not
    refused, or whose board was never reached, is as it was."""
    answered = {"stored", "refused", "busy"}
    if axi.get("ok") is not False or not classes or (
            word == "yes" and not answered & set(classes)):
        return axi
    failed = [cls for cls in classes if cls != "stored"]
    if not failed:
        # Every request was answered and kept: the refusal is the client's own.
        return axi
    verbs = _CLIENT_VERBS or {}
    called = call_words(sys.argv[1:] if argv is None else list(argv))
    verb = called[0] if called[0] in verbs else str(axi.get("verb") or "")
    lines = [str(line) for line in axi.get("help") or [] if not _CHECK_IT_RUNS.search(str(line))]
    if word == "check":
        first = UNSHOWN_LINE if verb in UNSHOWN_WRITES else LOST_WRITE_READS.get(verb)
        if first and first != UNSHOWN_LINE:
            first = _lost_write_read(first, axi, verbs, called)
        lines = [first, *lines] if first else lines
    elif failed and failed[-1] == "busy":
        lines = [BUSY_LINE]
    if not any(_names_command(line, verbs) for line in lines) and not board_helped \
            and word != "check" and failed[-1:] != ["busy"]:
        lines += [line for line in [refusal_read(axi, verbs, called)] if line]
    if "help" in axi:
        return {**axi, "help": _without_session_reports(lines)}
    result = {}
    for key, value in axi.items():
        if key == "context" and lines:
            result["help"] = _without_session_reports(lines)
        result[key] = value
    return result


def _names_command(line, verbs):
    """True when `line` begins with a command of `verbs`, not with words
    that only begin with one of its verbs ("check the .env ...")."""
    words = _head_words(line)
    return bool(words) and words[0] in verbs and (
        len(words) == 1 or words[1].startswith("-")
        or (verbs[words[0]] is not None and bool(_positionals(verbs[words[0]]))))


def _lost_write_read(line, axi, verbs, called):
    """The read `line`, its ids filled in from the answer, the call and the
    cycle the board holds the run's agent bound to."""
    held, options = held_values(axi), call_options(called)
    agent = held.get("agent") or options.get("--agent")
    bound = _core._bound_cycle_id(_core.preflight_agents, agent)[1] if _core else None
    held = {**held, "agent": agent,
            "active-cycle": held.get("active-cycle") or options.get("--cycle") or bound,
            "goal": options.get("--id") if called[:1] == [GOAL_VERB] else None}
    if _head_words(line)[0] == "--agent":
        agent = held.get("agent")
        return line.replace("--agent <agentId>", shell_option("--agent", agent), 1) \
            if agent else None
    filled = fix_line(line, verbs, {k: v for k, v in held.items() if v is not None}, options)
    return None if "<" in filled.partition(" — ")[0] else filled


def complete_help(axi, argv=None):
    """`axi`, an envelope as `axi_object` assembled it, with its `help`
    completed as this module's docstring says, and an `error` carrying the
    board's whole answer reduced to its words (`plain_error`). Answers a new
    dict, its keys in the same order (a `help` it lacked goes before
    `context`, and only when there is something to say)."""
    argv = sys.argv[1:] if argv is None else list(argv)
    lines = completed_lines(axi, _CLIENT_VERBS or {}, call_words(argv))
    verb = str(axi.get("verb") or "")
    caller = _core._CALLER.caller_object() if _core is not None and verb == "status" else None
    silence = _core._CALLER.silence_warning(verb) if _core is not None else None
    result = {}
    for key, value in axi.items():
        if key == "context" and caller is not None:
            result["caller"] = caller
        if key == "context" and "help" not in axi and lines:
            result["help"] = lines
        if key == "warnings" and silence is not None and isinstance(value, list):
            value = [*value, silence]
        result[key] = value
    if "help" in axi:
        result["help"] = lines
    if "error" in result:
        result["error"] = plain_error(result["error"])
    return result
