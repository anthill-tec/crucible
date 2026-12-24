"""The verbs a dispatcher reports through, shared by the client fleet: the
four session verbs, `session-start`, `session-state`, `session-spend` and
`session-end`, and the orchestrator's `orchestrator-event`.

A dispatcher reports an agent's session through them: its start, the states it
works through, its spend so far and its end. Each verb sends one report, one
POST to the board's session route, and nothing else: it registers no agent and
sends no heartbeat of its own (the board counts the report as one).

- A report is given by flags, one per field, or whole as JSON
  (`--report <file>`, or `--report -` for stdin) in the shape the session
  report schema describes. The body the board receives is the same either
  way: `projectKey`, the session's target, and exactly the fields given. A
  field not given is not sent, and a field given both ways is refused.
- `session-start` names its agent (`--agent`, sent as `agentId`). The later
  verbs name the session (`--session`, sent as `session`) or the agent, which
  means that agent's open session (`--agent`, sent as `agentId`).
- The schema, `crucible-session-report.schema.json` beside the clients, is the
  one source of a report's fields: a report is checked against it, and each
  flag's value is read as the type the schema gives its field, before anything
  is sent. It is read when a verb runs, never when this module loads.
- A report the schema refuses answers the usage envelope (exit 2, `ok:false`,
  `help` naming `<verb> --help`) with an error naming the field; one the board
  refuses answers the board's error and help (exit 1).
- `session-start --dispatched-by <id>` names who dispatched the session, by
  its agent id on the board.
- `session-start --plan <name>` names the provider plan the session uses.
- `quota` reports a provider plan's windows (each window's name, the share of
  it used and when it resets): one window by flags, or one or several as a
  JSON report the schema describes under `quota`, as one POST to the board's
  quota route with the `--agent` given. It is refused and answered as the
  session verbs are, and its `--agent` must hold more than blanks.
- `orchestrator-event` sends one POST to the board's event route: its
  reporter (`--agent`, its agent id on the board, sent as `reporter`), its
  type and text, each more than blanks, and the cycle, CR and time given. It takes `--format toon|json`.
  It is refused and answered as the session verbs are.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory under a name derived from its own, and re-exports
every name it defines: a client reaches `_axi().add_session_verbs` and
`_axi().cmd_session`, which runs the event verb and `quota` too. Once loaded, the core binds `_core` to a live view of
its own namespace, and every core name this module uses is read through that
view at call time.

It imports only the standard library, and needs no test tool, coverage
package or project configuration beyond the board and the project's key.
"""

import argparse
import json
import math
import os
import sys
import typing

#: The core this module is bound to: a live view of `_crucible_axi.py`'s
#: namespace, set by the core's loader once this module has run.
_core: typing.Any = None


# ── The verbs, their routes and their flags ─────────────────────────────────

#: The four verbs, in the order a session goes through them.
SESSION_VERBS = ("session-start", "session-state", "session-spend", "session-end")

#: The session report schema's file name, beside the clients.
SESSION_SCHEMA_FILE = "crucible-session-report.schema.json"

#: The board route each verb posts to.
SESSION_ROUTES = {verb: f"/api/v2/sessions/{verb.split('-', 1)[1]}"
                  for verb in SESSION_VERBS}

#: The spend flags each verb that carries a spend takes: the flag, the field
#: it sets as a path into the report, and its help.
_SPEND_FLAGS = (
    ("--input-tokens", ("spend", "tokens", "input"), "Input tokens so far."),
    ("--output-tokens", ("spend", "tokens", "output"), "Output tokens so far."),
    ("--cache-read-tokens", ("spend", "tokens", "cacheRead"),
     "Tokens read from the cache so far."),
    ("--cache-creation-tokens", ("spend", "tokens", "cacheCreation"),
     "Tokens written to the cache so far."),
    ("--thinking-tokens", ("spend", "tokens", "thinking"),
     "Thinking or reasoning tokens so far."),
    ("--context-tokens", ("spend", "contextTokens"),
     "The context loaded at the session's start, apart from the work's own tokens."),
    ("--cost-usd", ("spend", "costUsd"),
     "A cost the harness reports itself so far, in US dollars."),
)

#: Each verb's field flags, besides `--agent`, `--session` and `--report`.
SESSION_FLAGS = {
    "session-start": (
        ("--role", ("role",), "The role the agent runs in (required)."),
        ("--actor", ("actor",), "agent or orchestrator."),
        ("--harness", ("harness",), "The harness the agent runs in."),
        ("--provider", ("provider",), "The model's provider."),
        ("--model", ("model",), "The model."),
        ("--effort", ("effort",), "The reasoning effort, in the harness's words."),
        ("--billing", ("billing",), "plan or pay-per-token."),
        ("--plan", ("plan",),
         "The provider plan the session uses, by the name its quota reports "
         "give it, sent as given. Not given, it is the provider's only plan, "
         "or unknown."),
        ("--cap-cost-usd", ("cap", "costUsd"), "The role's cost cap, in US dollars."),
        ("--cap-tokens", ("cap", "tokens"), "The role's token cap."),
        ("--started-at", ("startedAt",),
         "When the session started, in epoch milliseconds."),
        ("--cycle", ("cycleId",), "The cycle the session works in."),
        ("--cr", ("cr",), "The CR the session works on, before a plan exists."),
        ("--dispatched-by", ("dispatchedBy",),
         "Who dispatched the session, by its agent id on the board: the id a "
         "message's orchestrator reads as (WORKFLOW_ORCHESTRATOR), such as "
         "mainline. The board takes any text and checks none. The start is the "
         "dispatch, and an end as done is the report back to it; not given, it "
         "reads unknown."),
    ) + _SPEND_FLAGS,
    "session-state": (
        ("--state", ("state",), "working, blocked or done (required)."),
        ("--message", ("message",), "What the state is about."),
    ),
    "session-spend": _SPEND_FLAGS,
    "session-end": (
        ("--end-state", ("endState",), "done, abandoned or unknown (required)."),
        ("--verdict", ("verdict",), "The verdict, kept as reported."),
        ("--acs-met", ("acsMet",),
         "For VERIFY, the acceptance criteria met, counted on the plan the "
         "session worked on; one naming only its CR counts on the plan open "
         "as it ends, else the CR's latest."),
        ("--ended-at", ("endedAt",), "When the session ended, in epoch milliseconds."),
    ) + _SPEND_FLAGS,
}

#: The one-line help each verb carries in its client's verb list.
SESSION_HELP = {
    "session-start": "Start an agent's session on the board; answers its id.",
    "session-state": "Report a session's state: working, blocked or done.",
    "session-spend": "Report a session's spend so far, as running totals.",
    "session-end": "End a session: done, abandoned or unknown, with its verdict.",
}

#: One short example per verb, by flags.
_EXAMPLES = {
    "session-start": ("--agent <id> --role VERIFY --harness pi --model <model> --cycle <id> "
                      "--dispatched-by mainline"),
    "session-state": "--agent <id> --state blocked --message 'waiting on a ruling'",
    "session-spend": "--session <id> --input-tokens 1200 --output-tokens 340 --cost-usd 0.42",
    "session-end": "--agent <id> --end-state done --verdict PASS --acs-met 5",
}

#: The quota verb, and the board route it posts to.
QUOTA_VERB = "quota"
QUOTA_ROUTE = "/api/v2/quota"

#: Its one-line help in its client's verb list.
QUOTA_HELP = ("Report a provider plan's quota: each window's name, the share "
              "of it used and when it resets.")

#: The quota report's top-level flags: the flag, the field and its help.
_QUOTA_FLAGS = (
    ("--provider", ("provider",), "The plan's provider (required)."),
    ("--plan", ("plan",),
     "The plan, by the name sessions give it with session-start --plan "
     "(required)."),
)

#: The flags giving one window: the flag, its field in the window and its help.
_QUOTA_WINDOW_FLAGS = (
    ("--window", "name", "The window's name, as the vendor gives it."),
    ("--used-percent", "usedPercent",
     "The share of the window used, in percent: a number of 0 or more, "
     "above 100 when the vendor reports it so."),
    ("--resets-at", "resetsAt", "When the window resets, in epoch milliseconds."),
)

_QUOTA_DESCRIPTION = (
    f"{QUOTA_HELP}\n\n"
    "--agent <id> names the project's agent that read the figures (required). "
    "Give one window by flags (--provider, --plan, --window, --used-percent, "
    "--resets-at), or one or several whole as JSON with --report <file> "
    "(--report - reads stdin): an object holding the schema's `version`, "
    "`provider`, `plan` and `windows`, each window {name, usedPercent, "
    f"resetsAt}}, in the shape {SESSION_SCHEMA_FILE} describes under quota. "
    "Quota is board-wide: every report is kept, a window past its reset "
    "reads unknown until it is reported again, and the board estimates each "
    "project's share from its sessions' cost on the plan. One POST to "
    f"{QUOTA_ROUTE}, and nothing else: no registration, no heartbeat.\n\n"
    f"example: {QUOTA_VERB} --agent <id> --provider anthropic --plan max "
    "--window week --used-percent 37.5 --resets-at 1798761600000")

#: The orchestrator's event verb, and the board route it posts to.
EVENT_VERB = "orchestrator-event"
EVENT_ROUTE = "/api/v2/orchestrator-events"

#: Its one-line help in its client's verb list.
EVENT_HELP = "Record an orchestrator's event: a type in its own words, a text, " \
             "and a cycle, a CR or neither."

_EVENT_DESCRIPTION = (
    f"{EVENT_HELP}\n\n"
    "The event is a record: the type is the reporter's own word, and the board "
    "gives it no meaning. --agent names the reporter by its agent id on the "
    "board, the id a message's orchestrator reads as (WORKFLOW_ORCHESTRATOR). "
    "--agent, --type and --text are required and must hold "
    "more than blanks; --cycle and --at are whole numbers. One POST to "
    f"{EVENT_ROUTE}, and nothing else: no registration, no heartbeat.\n\n"
    f"example: {EVENT_VERB} --agent mainline --type ruling-asked "
    "--text 'asked the user about the gate' --cycle 1290")

#: The event's text flags, each with its body key and its `args` name.
_EVENT_WORDS = (("--agent", "reporter", "event_reporter"),
                ("--type", "type", "event_type"),
                ("--text", "text", "event_text"))

#: The event's whole-number flags, each with its body key and its `args` name.
_EVENT_NUMBERS = (("--cycle", "cycleId", "event_cycle"),
                  ("--at", "at", "event_at"))

_TARGET_HELP = (
    "Name the session by --session <id>, or by --agent <id>, which means that "
    "agent's open session.")


def _dest(path):
    return "session_field_" + "_".join(path)


def _description(verb):
    target = ("--agent <id> names the agent the session is started for (required)."
              if verb == "session-start" else _TARGET_HELP)
    return (
        f"{SESSION_HELP[verb]}\n\n"
        f"{target}\n"
        f"Give the report by flags, one per field, or whole as JSON with "
        f"--report <file> (--report - reads stdin): an object holding the "
        f"schema's `version` and the verb's fields, in the shape "
        f"{SESSION_SCHEMA_FILE} beside the clients describes. A field not "
        f"given is not sent and reads unknown; a field given both ways is "
        f"refused. Spend figures are running totals: the latest report wins.\n\n"
        f"example: {verb} {_EXAMPLES[verb]}")


def add_session_verbs(sub, func, add_project_dir_arg):
    """Add the four session verbs to a client's verb list `sub`, each running
    `func` and taking the client's own project-dir flag
    (`add_project_dir_arg`)."""
    for verb in SESSION_VERBS:
        parser = sub.add_parser(
            verb, help=SESSION_HELP[verb], description=_description(verb),
            formatter_class=argparse.RawDescriptionHelpFormatter)
        parser.add_argument(
            "--agent", metavar="ID",
            help=("The agent the session is started for (sent as agentId)."
                  if verb == "session-start" else
                  "The agent whose open session this reports on (sent as agentId)."))
        if verb != "session-start":
            parser.add_argument(
                "--session", dest="session_id", metavar="ID",
                help="The session this reports on, by the id session-start answered.")
        parser.add_argument(
            "--report", dest="session_report", metavar="FILE|-",
            help=(f"The whole report as JSON, from a file or from stdin (-), in "
                  f"the shape {SESSION_SCHEMA_FILE} describes."))
        for flag, path, text in SESSION_FLAGS[verb]:
            parser.add_argument(flag, dest=_dest(path), default=None,
                                metavar=flag.lstrip("-").upper(), help=text)
        add_project_dir_arg(parser)
        parser.set_defaults(func=func, session_verb=verb)
    _add_event_verb(sub, func, add_project_dir_arg)
    _add_quota_verb(sub, func, add_project_dir_arg)


def _add_quota_verb(sub, func, add_project_dir_arg):
    """Add `quota` to a client's verb list `sub`, running `func` as the
    session verbs do."""
    parser = sub.add_parser(
        QUOTA_VERB, help=QUOTA_HELP, description=_QUOTA_DESCRIPTION,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--agent", metavar="ID",
                        help="The project's agent that read the figures "
                             "(required; sent as agentId).")
    parser.add_argument(
        "--report", dest="session_report", metavar="FILE|-",
        help=(f"The whole report as JSON, from a file or from stdin (-), in "
              f"the shape {SESSION_SCHEMA_FILE} describes under quota."))
    for flag, path, text in _QUOTA_FLAGS:
        parser.add_argument(flag, dest=_dest(path), default=None,
                            metavar=flag.lstrip("-").upper(), help=text)
    for flag, key, text in _QUOTA_WINDOW_FLAGS:
        parser.add_argument(flag, dest=_dest(("windows", key)), default=None,
                            metavar=flag.lstrip("-").upper(), help=text)
    add_project_dir_arg(parser)
    parser.set_defaults(func=func, session_verb=QUOTA_VERB)


def _add_event_verb(sub, func, add_project_dir_arg):
    """Add `orchestrator-event` to a client's verb list `sub`, running `func`
    as the session verbs do."""
    parser = sub.add_parser(
        EVENT_VERB, help=EVENT_HELP, description=_EVENT_DESCRIPTION,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--agent", dest="event_reporter", required=True,
                        metavar="ID",
                        help="Who reports the event, by its agent id on the board: "
                             "the id a message's orchestrator reads as "
                             "(WORKFLOW_ORCHESTRATOR), such as mainline. The board "
                             "takes any text and checks none (required; sent as "
                             "reporter).")
    parser.add_argument("--type", dest="event_type", required=True, metavar="TYPE",
                        help="The event's type, in the reporter's own words "
                             "(required). The board gives it no meaning.")
    parser.add_argument("--text", dest="event_text", required=True, metavar="TEXT",
                        help="A short text saying what happened (required).")
    parser.add_argument("--cycle", dest="event_cycle", metavar="ID",
                        help="The cycle the event belongs to; it may have finished.")
    parser.add_argument("--cr", dest="event_cr", metavar="CR",
                        help="The CR the event belongs to; with --cycle, it must "
                             "be the cycle's CR.")
    parser.add_argument("--at", dest="event_at", metavar="MS",
                        help="When it happened, in epoch milliseconds; the "
                             "board's clock when not given.")
    _core.add_status_format_arg(parser)
    add_project_dir_arg(parser)
    parser.set_defaults(func=func, session_verb=EVENT_VERB)


# ── The schema and the report ───────────────────────────────────────────────

class _Refused(Exception):
    """A report refused before anything is sent; its message names the field."""


def _schema_path():
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), SESSION_SCHEMA_FILE)


def read_session_schema():
    """The session report schema beside this module, parsed; `_Refused` when
    it is missing or is not a JSON object with an integer `version`."""
    path = _schema_path()
    try:
        with open(path, encoding="utf-8") as handle:
            document = json.load(handle)
    except OSError as exc:
        raise _Refused(f"the session report schema is unreadable at {path}: {exc}") from exc
    except ValueError as exc:
        raise _Refused(f"the session report schema at {path} is not JSON: {exc}") from exc
    if not isinstance(document, dict) or type(document.get("version")) is not int:
        raise _Refused(f"the session report schema at {path} states no integer version")
    return document


def _read_report(source, schema):
    """The JSON report at `source` (a path, or `-` for stdin), its `version`
    checked against the schema's and dropped."""
    where = "--report - (stdin)" if source == "-" else source
    try:
        if source == "-":
            text = sys.stdin.read()
        else:
            with open(source, encoding="utf-8") as handle:
                text = handle.read()
    except OSError as exc:
        raise _Refused(f"the report {where} cannot be read: {exc.strerror or exc}") from exc
    try:
        document = json.loads(text)
    except ValueError as exc:
        raise _Refused(f"the report {where} is not JSON: {exc}") from exc
    if not isinstance(document, dict):
        raise _Refused(f"the report {where} must be a JSON object")
    report = dict(document)
    version = report.pop("version", None)
    if type(version) is not int:
        raise _Refused(f"version is required: the report {where} must state the "
                       f"schema's integer version, {schema['version']}")
    if version != schema["version"]:
        raise _Refused(f"version {version} is not the session report schema's "
                       f"version, {schema['version']}")
    return report


def _descriptor_at(fields, path):
    descriptor = None
    for key in path:
        if not isinstance(fields, dict) or key not in fields:
            return None
        descriptor = fields[key]
        fields = descriptor.get("fields")
        if fields is None and isinstance(descriptor.get("items"), dict):
            fields = descriptor["items"].get("fields")
    return descriptor


def _flag_value(flag, path, raw, fields):
    """A flag's value, read as the type the schema gives its field."""
    name = ".".join(path)
    descriptor = _descriptor_at(fields, path)
    if descriptor is None:
        raise _Refused(f"{flag} sets {name}, which the session report schema "
                       f"does not describe")
    kind = descriptor.get("type")
    if kind == "integer":
        try:
            return int(raw)
        except ValueError:
            raise _Refused(f"{name} ({flag}) must be a whole number (got {raw!r})") from None
    if kind == "number":
        try:
            return int(raw)
        except ValueError:
            try:
                return float(raw)
            except ValueError:
                raise _Refused(f"{name} ({flag}) must be a number (got {raw!r})") from None
    return raw


def _flag_report(args, flags, report, fields):
    """`report` with every field given by one of `flags` set in it; a field
    the JSON report already gives is refused."""
    merged = json.loads(json.dumps(report))
    for flag, path, _ in flags:
        raw = getattr(args, _dest(path), None)
        if raw is None:
            continue
        name = ".".join(path)
        node = merged
        for key in path[:-1]:
            inner = node.setdefault(key, {})
            if not isinstance(inner, dict):
                raise _Refused(f"{name} ({flag}) cannot be set: the report's "
                               f"{key} is not an object")
            node = inner
        if path[-1] in node:
            raise _Refused(f"{name} is given both in the report and by {flag}; "
                           f"give it once")
        node[path[-1]] = _flag_value(flag, path, raw, fields)
    return merged


def _check_list(name, value, descriptor):
    """Check a list against its descriptor: each item against `items`, at
    least `minItems` of them, and no two sharing their `uniqueBy` field."""
    if not isinstance(value, list):
        raise _Refused(f"{name} must be a list (got {json.dumps(value)})")
    fewest = descriptor.get("minItems")
    if fewest is not None and len(value) < fewest:
        raise _Refused(f"{name} must hold at least {fewest} item"
                       f"{'' if fewest == 1 else 's'} (got {json.dumps(value)})")
    item = descriptor.get("items") or {}
    for index, element in enumerate(value):
        _check_value(f"{name}[{index}]", element, item)
    key = descriptor.get("uniqueBy")
    if key:
        seen = set()
        for index, element in enumerate(value):
            if element[key] in seen:
                raise _Refused(f"{name}[{index}].{key} {json.dumps(element[key])} "
                               f"is given twice in {name}: give each {key} once")
            seen.add(element[key])


def _is_kind(kind, value):
    """Whether `value` is of the scalar `kind`: a string, an integer, or a
    finite number."""
    if kind == "string":
        return isinstance(value, str)
    if kind == "integer":
        return type(value) is int
    return type(value) in (int, float) and math.isfinite(value)


def _check_value(name, value, descriptor):
    kind = descriptor.get("type")
    if kind == "list":
        _check_list(name, value, descriptor)
        return
    if kind == "object":
        if not isinstance(value, dict):
            raise _Refused(f"{name} must be an object (got {json.dumps(value)})")
        _check_fields(value, descriptor.get("fields") or {}, name + ".")
        fewest = descriptor.get("minFields")
        if fewest is not None and len(value) < fewest:
            raise _Refused(f"{name} must give at least {fewest} of "
                           f"{', '.join(descriptor.get('fields') or {})}: one with "
                           f"fewer reports nothing")
        return
    if not _is_kind(kind, value):
        raise _Refused(f"{name} must be {'a' if kind != 'integer' else 'an'} "
                       f"{kind} (got {json.dumps(value)})")
    values = descriptor.get("values")
    if values and value not in values:
        raise _Refused(f"{name} must be one of {' | '.join(values)} "
                       f"(got {json.dumps(value)})")
    if kind == "string":
        _check_text(name, value, descriptor)
        return
    minimum = descriptor.get("min")
    if minimum is not None and value < minimum:
        raise _Refused(f"{name} must be {minimum} or more (got {json.dumps(value)})")


def _check_text(name, value, descriptor):
    """Check a text against its descriptor's `minLength`, and, when it gives
    `words`, that it holds more than blanks."""
    shortest = descriptor.get("minLength")
    if shortest is not None and len(value) < shortest:
        raise _Refused(f"{name} must be at least {shortest} character"
                       f"{'' if shortest == 1 else 's'} long (got {json.dumps(value)})")
    if descriptor.get("words") is True and not value.strip():
        raise _Refused(f"{name} must be a text of more than blanks "
                       f"(got {json.dumps(value)})")


def _check_fields(report, fields, prefix=""):
    """Check `report` against the schema's `fields`: no field it does not
    describe, each given field of its type, and every required one given."""
    for name, value in report.items():
        if name not in fields:
            raise _Refused(f"{prefix}{name} is not a field of this report; the "
                           f"session report schema describes "
                           f"{', '.join(prefix + f for f in fields)}")
        _check_value(prefix + name, value, fields[name])
    for name, descriptor in fields.items():
        if descriptor.get("required") is True and name not in report:
            raise _Refused(f"{prefix}{name} is required")


def build_session_report(args, verb):
    """The report `args` gives `verb`, from its JSON report and its flags,
    checked against the session report schema; `_Refused` naming the field
    when it breaks it."""
    schema = read_session_schema()
    entry = (schema.get("verbs") or {}).get(verb)
    fields = entry.get("fields") if isinstance(entry, dict) else None
    if not isinstance(fields, dict):
        raise _Refused(f"the session report schema describes no {verb} report")
    source = getattr(args, "session_report", None)
    report = _read_report(source, schema) if source is not None else {}
    if verb == QUOTA_VERB:
        report = _flag_report(args, _QUOTA_FLAGS, report, fields)
        report = _window_report(args, report, fields)
    else:
        report = _flag_report(args, SESSION_FLAGS[verb], report, fields)
    _check_fields(report, fields)
    return report


def _window_report(args, report, fields):
    """`report` with the one window its window flags give, when any is
    given; a report that already gives its windows is refused."""
    window = {}
    for flag, key, _ in _QUOTA_WINDOW_FLAGS:
        raw = getattr(args, _dest(("windows", key)), None)
        if raw is None:
            continue
        if "windows" in report:
            raise _Refused(f"windows is given both in the report and by {flag}; "
                           f"give the windows once")
        window[key] = _flag_value(flag, ("windows", key), raw, fields)
    if window:
        report["windows"] = [window]
    return report


def _target(args, verb):
    """The body keys naming the session: `agentId` and, on a later verb,
    `session`, as given."""
    agent = getattr(args, "agent", None)
    session = getattr(args, "session_id", None)
    if verb == "session-start":
        if not agent:
            raise _Refused("session-start needs --agent <id>: the agent the "
                           "session is started for (sent as agentId)")
        return {"agentId": agent}
    if not agent and not session:
        raise _Refused(f"{verb} needs --session <id> or --agent <id>: the "
                       f"session it reports on, or the agent whose open "
                       f"session it is")
    target = {}
    if session:
        target["session"] = session
    if agent:
        target["agentId"] = agent
    return target


# ── The verb ────────────────────────────────────────────────────────────────

def _refuse_usage(verb, detail, fmt=None):
    """The usage envelope for a report refused before anything is sent, and
    its exit."""
    context = {k: v for k, v in _core.axi_context(None).items() if v is not None}
    _core.emit_axi(verb, False, {"error": detail, "help": [f"{verb} --help"]},
                   context, [], legacy_line=f"{verb}: ok=False error={detail}",
                   fmt=fmt or _core.AXI_FORMAT_TOON)
    return 2


def build_event(args):
    """The event `args` gives, as the body's `reporter`, `type`, `text` and
    whichever of `cycleId`, `cr` and `at` are given; `_Refused` naming the
    flag of a text missing or blank, or of a number that is not whole."""
    event = {}
    for flag, key, dest in _EVENT_WORDS:
        value = getattr(args, dest, None)
        if value is None or not value.strip():
            raise _Refused(f"{EVENT_VERB} needs {flag} <text> of more than blanks "
                           f"(sent as {key}; got {json.dumps(value)})")
        event[key] = value
    for flag, key, dest in _EVENT_NUMBERS:
        raw = getattr(args, dest, None)
        if raw is None:
            continue
        try:
            event[key] = int(raw)
        except ValueError:
            raise _Refused(f"{flag} must be a whole number (got {raw!r})") from None
    cr = getattr(args, "event_cr", None)
    if cr is not None:
        event["cr"] = cr
    return event


def cmd_orchestrator_event(args, project_dir, ops):
    """Record one orchestrator's event: one POST to the event route, the
    event checked first. Answers the event's id and whether it changed the
    board, as TOON or, with `--format json`, as one JSON object."""
    fmt = getattr(args, "format", None)
    try:
        event = build_event(args)
    except _Refused as refusal:
        return _refuse_usage(EVENT_VERB, str(refusal), fmt)
    emit = _core._status_emitter(args, ops)
    body = {"projectKey": ops.project_key(project_dir), **event}
    resp = ops.post(EVENT_ROUTE, body) or {}
    context = ops.context(project_dir)
    if not resp.get("ok"):
        fields = _refusal_fields(resp, ops.base_url, EVENT_VERB)
        emit(EVENT_VERB, False, fields, context, [],
             f"{EVENT_VERB}: ok=False error={fields['error']}")
        return 1
    steps = resp.get("help")
    fields = {"changed": bool(resp.get("changed", False)), "id": resp.get("id"),
              "help": ([str(s) for s in steps] if isinstance(steps, list) and steps
                       else [f"{EVENT_VERB} --help"])}
    emit(EVENT_VERB, True, fields, context, [],
         f"{EVENT_VERB}: ok=True id={fields['id']} changed={fields['changed']}")
    return 0


def cmd_quota(args, project_dir, ops):
    """Report a provider plan's quota: one POST to the quota route, the
    report checked against the schema first. Answers whether it changed the
    board."""
    agent = getattr(args, "agent", None)
    try:
        if agent is None or not agent.strip():
            raise _Refused(f"{QUOTA_VERB} needs --agent <id> of more than blanks: "
                           f"the project's agent that read the figures (sent "
                           f"as agentId; got {json.dumps(agent)})")
        report = build_session_report(args, QUOTA_VERB)
    except _Refused as refusal:
        return _refuse_usage(QUOTA_VERB, str(refusal))
    body = {"projectKey": ops.project_key(project_dir), "agentId": agent, **report}
    resp = ops.post(QUOTA_ROUTE, body) or {}
    context = ops.context(project_dir, agent_id=agent)
    if not resp.get("ok"):
        fields = _refusal_fields(resp, ops.base_url, QUOTA_VERB)
        ops.emit(QUOTA_VERB, False, fields, context, [],
                 f"{QUOTA_VERB}: ok=False error={fields['error']}")
        return 1
    steps = resp.get("help")
    fields = {"changed": bool(resp.get("changed", False)),
              "help": ([str(s) for s in steps] if isinstance(steps, list) and steps
                       else [f"{QUOTA_VERB} --help"])}
    ops.emit(QUOTA_VERB, True, fields, context, [],
             f"{QUOTA_VERB}: ok=True changed={fields['changed']}")
    return 0


def _refusal_fields(resp, base_url, verb):
    """The error and help of a report the board refused or never answered."""
    parsed = _core.server_failure_body(resp) or {}
    steps = resp.get("help")
    if isinstance(steps, list) and steps:
        help_steps = [str(s) for s in steps]
    else:
        help_steps = (_core.server_failure_help(resp)
                      or [f"check the Crucible server is running / reachable at "
                          f"{base_url}", f"{verb} --help"])
    return {"error": parsed.get("error") or resp.get("error")
            or "the board refused the report",
            "help": help_steps}


def cmd_session(args, project_dir, ops):
    """Send one session report: `args.session_verb`'s report, built from its
    JSON report and its flags and checked against the schema, as one POST to
    the verb's route. Answers the session the board reported on, and whether
    the report changed it."""
    verb = args.session_verb
    if verb == EVENT_VERB:
        return cmd_orchestrator_event(args, project_dir, ops)
    if verb == QUOTA_VERB:
        return cmd_quota(args, project_dir, ops)
    try:
        report = build_session_report(args, verb)
        target = _target(args, verb)
    except _Refused as refusal:
        return _refuse_usage(verb, str(refusal))
    body = {"projectKey": ops.project_key(project_dir), **target, **report}
    resp = ops.post(SESSION_ROUTES[verb], body) or {}
    context = ops.context(project_dir, agent_id=target.get("agentId"))
    if not resp.get("ok"):
        fields = _refusal_fields(resp, ops.base_url, verb)
        ops.emit(verb, False, fields, context, [],
                 f"{verb}: ok=False error={fields['error']}")
        return 1
    steps = resp.get("help")
    fields = {"session": resp.get("session"),
              "changed": bool(resp.get("changed", False)),
              "help": ([str(s) for s in steps] if isinstance(steps, list) and steps
                       else [f"{verb} --help"])}
    ops.emit(verb, True, fields, context, [],
             f"{verb}: ok=True session={fields['session']} changed={fields['changed']}")
    return 0
