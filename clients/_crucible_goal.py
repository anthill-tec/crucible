"""A project's goals, shared by the client fleet: the `goal` command.

A goal is the word a CR's `goal` names. The project registers what it
means: its promise, in one sentence, and what belongs under it. One command
reads and writes them:

- `goal` lists the project's goals, a table `goals[N]{id,promise,under,
  withdrawn}` in the order first registered, and `undescribed`, the goals CRs
  name that nobody registered: one `GET …/goals`. `--fields` adds columns
  (`author`, `at`) and `--full` adds every one, as the queue's do.
- `goal --id <goal>` reads that one whole, and its journal, newest last: one
  `GET …/goals/<id>`.
- `goal --id <goal> --promise "<words>" [--under "<words>"] --agent <id>`
  registers or changes a goal, and `--under` alone changes what belongs under
  a registered one; `goal --id <goal> --withdraw --agent <id>` withdraws it.
  Either is one `POST …/goals`, the orchestrator's, under its own registered
  id; the answer says whether it changed the board.

A read needs no `--agent`. The texts go as given, in UTF-8; their lengths
and lines are the board's to refuse, and its words come through whole. What
the client can know is wrong is refused before anything is sent, exit 2: a
write without `--agent`, `--withdraw` beside a text, a text without `--id`.
Which answers lead here is said where every answer's next steps are,
`_crucible_next.py`.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, as it loads the session module, and re-exports
its names: a client reaches `_axi().add_goal_verb` and `_axi().cmd_goal`.
Every core name it uses is read through `_core` at call time.

It imports only the standard library.
"""

import json
import typing
import urllib.parse

#: The core this module is bound to, set by the core's loader.
_core: typing.Any = None

#: The verb.
GOAL_VERB = "goal"

#: The listing's columns: the default set, then those `--fields` or
#: `--full` add.
GOAL_BASE_FIELDS = ("id", "promise", "under", "withdrawn")
GOAL_MORE_FIELDS = ("author", "at")

GOAL_HELP = ("A project's goals: what each promises and what belongs under it. "
             "Alone it lists them; with --id it reads one and its journal; with "
             "--promise or --under it registers or changes one, and with "
             "--withdraw it withdraws one (a write: the orchestrator's, with "
             "--agent). A read needs no --agent; --format json writes one JSON "
             "object.")

#: What a listing with nothing in it says.
NO_GOALS_LINE = "no goal is registered, and no CR names one"


def goals_path(project_key):
    """`…/projects/<key>/goals`, the route the listing reads and a write
    posts to."""
    return f"/api/v2/projects/{project_key}/goals"


def goal_path(project_key, goal):
    """`…/projects/<key>/goals/<id>`, the route one goal is read by."""
    return f"{goals_path(project_key)}/{urllib.parse.quote(goal, safe='')}"


def add_goal_verb(sub, func, *, parents=(), add_args=()):
    """Register the `goal` subparser on `sub`, once for the fleet: its
    flags, a client's shared parents and its project-dir adders."""
    gv = sub.add_parser(GOAL_VERB, parents=list(parents), help=GOAL_HELP)
    gv.add_argument("--id", dest="goal_id", metavar="GOAL",
                    help="The goal, the word a CR's goal names, as it is written. "
                         "Alone: read it and its journal.")
    gv.add_argument("--promise", dest="goal_promise", metavar="WORDS",
                    help="What the goal promises, in one line (up to 200 characters). "
                         "Registers or changes it: a write, with --agent.")
    gv.add_argument("--under", dest="goal_under", metavar="WORDS",
                    help="What belongs under the goal, in one line (up to 400 "
                         "characters). Alone, changes a registered goal: a write, "
                         "with --agent.")
    gv.add_argument("--withdraw", dest="goal_withdraw", action="store_true",
                    help="Withdraw the goal: it stays on its CRs, said withdrawn. "
                         "Never beside --promise or --under; a write, with --agent.")
    gv.add_argument("--agent", default=None,
                    help="The orchestrator's registered id: required for a write, "
                         "never for a read.")
    gv.add_argument("--fields",
                    help="Comma-separated EXTRA columns of the listing, after "
                         "id,promise,under,withdrawn: author, at.")
    gv.add_argument("--full", action="store_true",
                    help="Every column of the listing: author and at too.")
    _core.add_status_format_arg(gv)
    for adder in add_args:
        adder(gv)
    gv.set_defaults(func=func)


class _Refused(Exception):
    """A call refused before anything is sent; its message names the flag."""


def goal_write(args):
    """The body of the write `args` asks for, less its `agentId`, or None
    for a read; `_Refused` naming the flag of what the client knows is
    wrong."""
    goal = getattr(args, "goal_id", None)
    promise = getattr(args, "goal_promise", None)
    under = getattr(args, "goal_under", None)
    withdraw = bool(getattr(args, "goal_withdraw", False))
    texts = promise is not None or under is not None
    if not texts and not withdraw:
        return None
    if withdraw and texts:
        raise _Refused("--withdraw stands alone: a goal is withdrawn, or its "
                       "--promise and --under are written, never both at once")
    if goal is None:
        raise _Refused("a write names its goal: give --id <goal> with "
                       + ("--withdraw" if withdraw else "--promise or --under"))
    agent = getattr(args, "agent", None)
    if agent is None or not agent.strip():
        raise _Refused(f"a write is the orchestrator's: give --agent <id>, its "
                       f"registered id (sent as agentId; got {json.dumps(agent)})")
    if withdraw:
        return {"goal": goal, "withdraw": True}
    body = {"goal": goal}
    if promise is not None:
        body["promise"] = promise
    if under is not None:
        body["under"] = under
    return body


def goal_rows(goals, fields=None, full=False):
    """(PURE) The listing's rows: the default columns, then the extras
    `fields` asks for (every one with `full`), in the board's order. A value
    the board leaves out is null."""
    requested = list(GOAL_MORE_FIELDS) if full else [
        f.strip() for f in (fields or "").split(",") if f.strip()]
    keys = list(GOAL_BASE_FIELDS) + [f for f in requested if f not in GOAL_BASE_FIELDS]
    keys = list(dict.fromkeys(keys))
    return [{k: g.get(k) for k in keys} for g in goals if isinstance(g, dict)]


def _refuse_usage(detail, fmt=None):
    """The usage envelope for a call refused before anything is sent, and
    its exit."""
    context = {k: v for k, v in _core.axi_context(None).items() if v is not None}
    _core.emit_axi(GOAL_VERB, False, {"error": detail, "help": [f"{GOAL_VERB} --help"]},
                   context, [], legacy_line=f"{GOAL_VERB}: ok=False error={detail}",
                   fmt=fmt or _core.AXI_FORMAT_TOON)
    return 2


def _refusal_fields(resp):
    """The error and help of a call the board refused or never answered:
    the board's own words, and its help when it gave one."""
    parsed = _core.server_failure_body(resp) or {}
    steps = resp.get("help")
    if isinstance(steps, list) and steps:
        help_steps = [str(s) for s in steps]
    else:
        help_steps = _core.server_failure_help(resp) or []
    return {"error": parsed.get("error") or resp.get("error")
            or "the board refused the call",
            "help": help_steps}


def _read_fields(args, resp, goal):
    """The fields of an answered read: the listing, or one goal whole."""
    doors = _core._NEXT
    if goal is None:
        goals = [g for g in resp.get("goals") or [] if isinstance(g, dict)]
        undescribed = [str(u) for u in resp.get("undescribed") or []]
        if undescribed:
            steps = [doors.goal_registering_line(undescribed[0])]
        elif not goals:
            steps = [NO_GOALS_LINE]
        else:
            steps = []
        return ({"goals": goal_rows(goals, getattr(args, "fields", None),
                                    bool(getattr(args, "full", False))),
                 "undescribed": undescribed, "count": len(goals), "help": steps},
                f"{GOAL_VERB}: ok=True goals={len(goals)} undescribed={len(undescribed)}")
    held = resp.get("goal") if isinstance(resp.get("goal"), dict) else {"id": goal}
    steps = ([doors.goal_registering_line(goal)] if held.get("promise") is None
             else [doors.GOAL_LISTING_LINE])
    return ({"goal": held, "journal": [r for r in resp.get("journal") or []
                                       if isinstance(r, dict)],
             "help": steps},
            f"{GOAL_VERB}: ok=True goal={goal}")


def cmd_goal(args, project_dir, ops):
    """The `goal` command: a read (one GET) or a write (one POST), as the
    module's docstring says."""
    fmt = getattr(args, "format", None)
    try:
        write = goal_write(args)
    except _Refused as refusal:
        return _refuse_usage(str(refusal), fmt)
    emit = _core._status_emitter(args, ops)
    key = ops.project_key(project_dir)
    goal = getattr(args, "goal_id", None)
    agent = args.agent if write is not None else None
    if write is not None:
        resp = ops.post(goals_path(key), {"agentId": agent, **write}) or {}
    else:
        resp = ops.get(goal_path(key, goal) if goal is not None else goals_path(key)) or {}
    context = ops.context(project_dir, agent_id=agent)
    if not resp.get("ok"):
        fields = _refusal_fields(resp)
        emit(GOAL_VERB, False, fields, context, [],
             f"{GOAL_VERB}: ok=False error={fields['error']}")
        return 1
    if write is None:
        fields, line = _read_fields(args, resp, goal)
    else:
        changed = bool(resp.get("changed", False))
        fields = {"changed": changed, "goal": resp.get("goal"),
                  "help": [_core._NEXT.goal_read_line(goal)]}
        line = f"{GOAL_VERB}: ok=True goal={goal} changed={changed}"
    emit(GOAL_VERB, True, fields, context, [], line)
    return 0
