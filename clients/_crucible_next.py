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

import json
import re
import shlex
import sys
import typing

#: The core this module is bound to, set by the core's loader.
_core: typing.Any = None


# ── The chain ───────────────────────────────────────────────────────────────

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
              "scope — what the scoped gate would run"),
    "lint": ("scope — what the scoped gate would run",),
    "test": ("unit --agent <agentId> — the unit tier",
             "run <event> — the run as the board filed it"),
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
    "activity": ("quota — a provider plan's windows, as reported",
                 "orchestrator-event --agent <agentId> --type <type> --text <text> "
                 "— a decision or an event to record"),
    "project-meta": ("project-create --project-dir <dir> — the project on the "
                     "board, found or created by its token",
                     "plans — the open plans"),
    "quota": ("orchestrator-event --agent <agentId> --type <type> --text <text> "
              "— a decision or an event to record",),
    "orchestrator-event": ("quota — a provider plan's windows, as reported",),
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
                "cr-depends --cr <cr> — what it waits on"),
    "cr-depends": ("cr-supersede --cr <cr> --by <cr> — when another CR replaces it",
                   "cr-void --cr <cr> --reason <reason> — only when it will never "
                   "be done"),
    "cr-supersede": ("queue — the CRs filed and their order",),
    "cr-void": ("queue — the CRs filed and their order",),
    "plan-file": ("cr-depends --cr <cr> — what it waits on",
                  "plans — the open plans"),
    "plan-backfill": ("plans — the open plans",),
    "wave-sequence": ("cr-plan --cr <cr> — a CR into the wave",),
    # an orchestrator with a cycle active: its end, a cycle added or skipped,
    # a pause, the gate and what follows it, the CR's close
    "cycle-activate": ("register --agent <agentId> --role <role> --cycle <id> — "
                       "an agent bound to the cycle",
                       "checkpoint --cr <cr> — a pause, the plan kept"),
    "cycle-done": ("cycle-add <label> --plan <plan> --kind fix — one more cycle, a fix",
                   "pre-merge-gate --agent <agentId> — the gate before the merge"),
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
UNKNOWN_PROJECT_LINE = ("project-create --project-dir <dir> — the project on "
                        "the board, by its token")

_UNKNOWN_PROJECT = re.compile(r"\bunknown project\b", re.I)

#: The chain lines that hold only once a gate passed: left out of the answer
#: of a gate that ran and failed.
_AFTER_A_PASS = frozenset({"cr-close"})

#: The chain lines whose `--agent` is the caller's own, filled from the call
#: when the answer does not hold it: `{verb answering: {verb of the line}}`.
#: The caller is the one who runs them.
_CALLERS_OWN_AGENT = {"cycle-done": frozenset({"pre-merge-gate"})}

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
                               + [axi.get("cycle") if verb == "cycle-activate" and ok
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
     "project-create --project-dir <dir> — the project on the board, by its token"),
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
    if _PLACEHOLDER.fullmatch(word):
        # A value that is not one plain word is quoted, so the line runs as
        # it stands.
        value = shell_word(value)
    return _PLACEHOLDER.sub(lambda _m: value, word, count=1)


def _filled_option(flag, word, kind, held, given):
    """The words of `flag` with its value `word` filled in: one word,
    `flag=value`, when the value begins with a dash (`shell_option`)."""
    value = _fill(word, kind, held, given)
    if value.startswith("-") and value != word:
        return [f"{flag}={value}"]
    return [flag, value]


def fix_command(text, verbs, held, call_options, own=True):
    """`text`, which begins with a command of `verbs`, with what the answer
    holds filled in, the options it requires added and, in a line of this
    module's own (`own`), the flags its verb does not take left out; the
    prose after the command as it was. A line the verb or the board wrote
    keeps every word it was given, its placeholders filled."""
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
    if i == 1 and rest and rest[0]:
        # Words after a verb that are neither its options nor its arguments:
        # prose ("check the Crucible server ..."), never a command to complete.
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
    return " ".join(kept + rest)


def _shell_words(text):
    """`text` split at each space, as written, a quoted part of a word kept
    whole with its spaces: a value `shell_word` quoted stays one word."""
    words, word, quote = [], "", None
    for ch in text:
        if ch == " " and quote is None:
            words.append(word)
            word = ""
            continue
        word += ch
        if ch == quote:
            quote = None
        elif quote is None and ch in "'\"":
            quote = ch
    return [*words, word]


def _unknown_agent(verb, flag, words, i, eq, held):
    """True for the `--agent <agentId>` of a session command the answer
    holds no agent for, the session named by its id beside it."""
    return (verb in _SESSION_COMMANDS and flag == "--agent" and not eq
            and "--session" in words and not held.get("agent")
            and i + 1 < len(words) and bool(_PLACEHOLDER.fullmatch(words[i + 1])))


def _fix_part(part, verbs, held, call_options, own):
    stripped = part.lstrip()
    first = stripped.split(" ", 1)[0]
    if first in verbs:
        return part[:len(part) - len(stripped)] + fix_command(
            stripped, verbs, held, call_options, own)
    return part


def fix_line(line, verbs, held, call_options, own=True):
    """Every command `line` names, filled and completed (`fix_command`): the
    line up to its ` — `, or what follows a `: ` in it, and each part in
    parentheses or backquotes."""
    head, dash, tail = line.partition(" — ")
    if head.split(" ", 1)[0] in verbs:
        head = fix_command(head, verbs, held, call_options, own)
    else:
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
                                            own) + "`",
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


def _translated(lines, verbs, verb=""):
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
            if verb in _ORCHESTRATOR_CALLS and line.startswith("register "):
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
    itself), whatever its tests said."""
    events = axi.get("events")
    return bool(isinstance(events, list) and events) or isinstance(axi.get("run"), dict)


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
    is that cycle."""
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
        if axi.get("ok") is False and words[0] in _AFTER_A_PASS:
            continue
        added.append(line)
        named.add(words[0])
        if len(added) >= MAX_ADDED:
            break
    return added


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
    the command line was not refused as wrong by the parser."""
    narrowed = "help" not in axi and any(
        word == "--fields" or word.startswith("--fields=") for word in called)
    return bool(verbs) and not any(word in told for word in _UNREACHED) and not (
        narrowed or _USAGE_REFUSED)


def completed_lines(axi, verbs, called):
    """The `help` lines `axi` answers with, completed: see `complete_help`."""
    told = _told(axi)
    if _BUSY.search(told):
        return [BUSY_LINE]
    # The verb called, not the verb answering: `plans` answers as `status`
    # does, and is followed by what follows `plans`.
    verb = called[0] if called[0] in verbs else str(axi.get("verb") or "")
    lines, own = _translated([str(line) for line in axi.get("help") or []], verbs,
                             verb)
    lines = [line for line in lines if line in own or not repeats_call(line, called, True)]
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
    lines = [line for line, mine in fixed if not (mine and repeats_call(line, called))]
    if not lines and "help" in axi and verbs.get(str(axi.get("verb"))) is not None:
        lines = [f"{axi.get('verb')} --help"]
    return _without_session_reports(lines)


#: The commands that report a session, which no answer names when a
#: dispatcher reports it.
_SESSION_COMMANDS = ("session-start", "session-state", "session-spend", "session-end")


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
    of `_CALLERS_OWN_AGENT` takes the call's `--agent` when the answer holds
    none."""
    held, options = held_values(axi), call_options(called)
    callers = {**held, "agent": held.get("agent") or options.get("--agent")}
    mine = _CALLERS_OWN_AGENT.get(verb, frozenset())
    return [(fix_line(line, verbs,
                      callers if line in own and _head_words(line)[:1]
                      and _head_words(line)[0] in mine else held,
                      options, line in own), line in own)
            for line in lines]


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
    **dict.fromkeys(("test", "auto-ingest", "ingest", "unit", "integration", "module",
                     "e2e", "bdd", "regression"), _RUNS_READ),
}

#: The writes no command shows stored, and what the answer says instead.
UNSHOWN_WRITES = ("orchestrator-event", "release-propose", "gate-report")
UNSHOWN_LINE = ("no command shows whether this was stored: look for it on the "
                "project's page of the board before sending it again")


def after_a_failure(axi, word, classes, argv=None):
    """`axi`, a refused answer whose call is `word` to send again
    (`resend`), its `help` saying what helps, from `classes`: what the
    transport saw of each of the call's requests. An answer that is not
    refused, or whose board was never reached, is as it was."""
    answered = {"stored", "refused", "busy"}
    if axi.get("ok") is not False or not classes or (
            word == "yes" and not answered & set(classes)):
        return axi
    verbs = _CLIENT_VERBS or {}
    called = call_words(sys.argv[1:] if argv is None else list(argv))
    verb = called[0] if called[0] in verbs else str(axi.get("verb") or "")
    lines = [str(line) for line in axi.get("help") or [] if not _CHECK_IT_RUNS.search(str(line))]
    failed = [cls for cls in classes if cls != "stored"]
    if word == "check":
        first = UNSHOWN_LINE if verb in UNSHOWN_WRITES else LOST_WRITE_READS.get(verb)
        if first and first != UNSHOWN_LINE:
            first = _lost_write_read(first, axi, verbs, called)
        lines = [first, *lines] if first else lines
    elif failed and failed[-1] == "busy":
        lines = [BUSY_LINE]
    if not any(_names_command(line, verbs) for line in lines) \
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
    bound = getattr(_core, "bound_cycle_id", None) if _core is not None else None
    held = {**held, "agent": held.get("agent") or options.get("--agent"),
            "active-cycle": held.get("active-cycle") or options.get("--cycle") or bound}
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
