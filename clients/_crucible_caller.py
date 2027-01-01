"""Who the caller is: the newest session of the agent a call names, as the
board holds it, and what an answer says from it, shared by the client fleet.

A call that names an agent (`--agent`) reads that agent's newest session from
the board (`GET /api/v2/projects/<key>/sessions?newestOf=<agentId>`) before
the verb's own first request: a report or a run is a sign of life to the
board, and would hide the silence that came before it. From that read:

- **The report that is due** (`due_line`), the first line the chain adds
  after `register`, a run (`test`), a check and a gate, said as a command
  with the caller's ids: `session-start` when the board confirms the agent
  holds no open session, `session-state … --state working` when it holds one
  (a session the board took for lost counts as open: the report brings it
  back). `unregister` names `session-end` for an open session only. When the
  board can't say, neither.
- **The warning of silence** (`silence_warning`): an open session that is no
  orchestrator's (by its role or its actor: the board never takes such a
  session for lost), silent for at least half the project's
  `tombstoneAfterMs` (300 s unless the project set its own), is told how long
  it has been silent, when the board takes it for lost, and the
  `session-state` command that says it is at work. Past the whole time, that
  the board took it for lost, and that the same command brings it back.
- **The home view's `caller`** (`caller_object`), when the home view is
  given an id: the session's id, status and role (`None` when the board holds
  none, `"unknown"` when it can't say), the state and message last reported,
  the spend and the seconds silent.

The reads, in all bounded by `READS_BOUND_S`:

1. the session read, always, for a verb that offers or warns;
2. the project's thresholds (`GET /api/v2/projects`), only for an open
   session that is no orchestrator's and has been silent a second or more;
3. the agent's role (`GET /api/v2/agents?project=<key>`), only when the board
   confirmed no open session, `session-start` will be printed, and the call
   gave no `--role`. A role not found leaves `--role <role>` in the line.

A read that fails, is slow or can't be parsed changes nothing but what it
would have added: no warning about it, and the verb runs as without it.

**The dispatcher's variable.** With `CRUCIBLE_SESSION_WRITER=dispatcher` a
dispatcher reports the agent's session: no read is made for a hint (the home
view given an id still reads, for its `caller`), and no answer names a
session command or warns of silence (`dispatcher_reports`). Any other value,
or none, is as without it.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, binds `_core` to a view of its own namespace,
reads the caller in `run_verb` (`read_caller`), and `_crucible_next.py` asks
it for the report line, the warning and `caller` as each envelope is
assembled.

It imports only the standard library.
"""

import email.utils
import os
import time
import typing
import urllib.parse

#: The core this module is bound to, set by the core's loader.
_core: typing.Any = None

#: The variable a dispatcher sets, and the value that means it reports the
#: agent's session itself.
WRITER_VARIABLE = "CRUCIBLE_SESSION_WRITER"
DISPATCHER = "dispatcher"

#: All the reads of one call together wait this long at most, in seconds;
#: the session read alone at most `SESSION_READ_BOUND_S`.
READS_BOUND_S = 5.0
SESSION_READ_BOUND_S = 2.5

#: The board's own time after which a silent session is taken for lost, for
#: a project that set none.
DEFAULT_LOST_AFTER_MS = 300_000

#: The warning's code.
SILENCE_WARNING_CODE = "session-silent"

#: What `caller.session` says when the board could not say.
UNKNOWN = "unknown"

#: The verbs that never read: the session reports have just reported, and
#: the dispatcher's own reports (quota, an orchestrator's event) are
#: untouched; the calls only an orchestrator makes, whose session is never
#: warned and is offered nothing, read nothing either.
_NEVER_READ = frozenset({"session-start", "session-state", "session-spend",
                         "session-end", "quota", "orchestrator-event",
                         "project-create"})

#: The verbs whose answer offers the report that is due (`register`, a run,
#: a check, a gate), and the one that offers the session's end.
OFFERING_VERBS = frozenset({"register", "test", "check", "pre-merge-gate"})
ENDING_VERB = "unregister"

#: The home view's verb.
HOME_VERB = "status"

#: Statuses of a session that is not ended.
_OPEN = frozenset({"open", "abandoned"})


class _Reading:
    """What the board said of the caller, once per call."""

    def __init__(self, verb, agent):
        self.verb = verb
        self.agent = agent
        #: dict (the session), None (the board holds none) or UNKNOWN.
        self.session: typing.Any = UNKNOWN
        self.silent_s: int | None = None
        self.lost_after_ms: int | None = None
        self.role: str | None = None


#: The reading of this call, or None when no read was made.
_READING = None

#: The id the home view was given (`--agent` with no verb), or None.
_HOME_AGENT = None


#: The parsed arguments of the call being answered, or None.
_ARGS = None


def forget():
    """A new call: nothing read yet."""
    global _READING
    _READING = None


def called_args():
    """The parsed arguments of the call being answered, or None."""
    return _ARGS


def caller_role(verb):
    """The role the caller of `verb` works in, as the board holds it: its
    session's, else its registration's; None when the board was not asked
    or could not say."""
    reading = _reading_for(verb)
    if reading is None:
        return None
    session = reading.session
    if isinstance(session, dict):
        return "ORCHESTRATOR" if _orchestrators(session) else session.get("role")
    return reading.role


def note_home_agent(agent):
    """The id the top-level parser was given with no verb, or None."""
    global _HOME_AGENT
    _HOME_AGENT = agent if isinstance(agent, str) and agent.strip() else None


def home_agent():
    return _HOME_AGENT


def dispatcher_reports():
    """True when a dispatcher reports the agent's session itself."""
    return os.environ.get(WRITER_VARIABLE, "").strip() == DISPATCHER


def _prints_hints(args):
    """False when `--fields` narrows the answer to neither `help` nor
    `warnings`: nothing read would be printed."""
    fields = getattr(args, "fields", None)
    if not fields:
        return True
    named = {f.strip() for f in str(fields).split(",")}
    return bool(named & {"help", "warnings"})


def read_caller(args, project_key_fn):
    """Read the newest session of the agent `args` names, when the answer
    will print something from it; keep what the board said for this call.
    Never raises, prints nothing."""
    global _ARGS
    forget()
    _ARGS = args
    verb = getattr(args, "cmd", None)
    agent = getattr(args, "agent", None)
    if not isinstance(agent, str) or not agent.strip() or verb in _NEVER_READ:
        return
    # `goal` given an id to write under is the orchestrator's write.
    if verb in _core._NEXT._ORCHESTRATOR_CALLS or verb == _core._NEXT.GOAL_VERB \
            or not _prints_hints(args):
        return
    if dispatcher_reports() and verb != HOME_VERB:
        return
    if project_key_fn is None:
        return
    global _READING
    reading = _Reading(verb, agent)
    _READING = reading
    try:
        key = project_key_fn(args)
        base = _core.resolve_base_url()
    except (SystemExit, OSError, ValueError, _core.BoardUndeclared):
        return
    started = time.monotonic()
    found = _get(base, f"/api/v2/projects/{urllib.parse.quote(str(key), safe='')}"
                       f"/sessions?newestOf={urllib.parse.quote(agent, safe='')}",
                 SESSION_READ_BOUND_S)
    board_now = _board_time(_core.last_answer_date) if found is not None else None
    reading.session = _newest_session(found, agent)
    session = reading.session
    if isinstance(session, dict) and board_now is not None:
        last_seen = session.get("lastSeen")
        if isinstance(last_seen, (int, float)) and not isinstance(last_seen, bool):
            reading.silent_s = max(0, int(board_now - last_seen / 1000))
    left = min(READS_BOUND_S - SESSION_READ_BOUND_S,
               READS_BOUND_S - (time.monotonic() - started))
    if left <= 0:
        return
    if (isinstance(session, dict) and session.get("status") in _OPEN
            and not _orchestrators(session) and (reading.silent_s or 0) >= 1):
        reading.lost_after_ms = _lost_after_ms(_get(base, "/api/v2/projects", left), key)
    elif (session is None and verb in OFFERING_VERBS | {HOME_VERB}
          and not getattr(args, "role", None) and not dispatcher_reports()):
        reading.role = _registered_role(
            _get(base, f"/api/v2/agents?project={urllib.parse.quote(str(key), safe='')}",
                 left), agent)


def _board_time(date):
    """The board's time, in seconds, from the `Date` of its answer; None when
    it gave none that parses. Silence is counted on the board's clock, never
    the client's: two machines' clocks need not agree."""
    try:
        return email.utils.parsedate_to_datetime(date).timestamp() if date else None
    except (TypeError, ValueError):
        return None


def _get(base, path, bound):
    """The board's answer to a bounded GET, or None when it gave none that
    parses."""
    try:
        # No part of the command: its outcome never decides `resend`.
        with _core.unrecorded_requests():
            answer = _core.http_request(base, "GET", path, timeout=bound)
    except (OSError, ValueError):
        return None
    return answer if isinstance(answer, dict) and answer.get("ok") is True else None


def _newest_session(answer, agent):
    """The agent's newest session the read answered, None when the board
    holds none, UNKNOWN when the answer is not the read's."""
    if answer is None or not isinstance(answer.get("sessions"), list):
        return UNKNOWN
    rows = [row for row in answer["sessions"] if isinstance(row, dict)]
    if len(rows) != len(answer["sessions"]):
        return UNKNOWN
    rows = [row for row in rows if row.get("agentId") == agent]
    if not rows:
        return None
    row = rows[0]
    if not isinstance(row.get("id"), str) or not isinstance(row.get("status"), str):
        return UNKNOWN
    return row


def _lost_after_ms(answer, key):
    """The project's `tombstoneAfterMs`, the board's default when it set
    none; None when the projects' answer could not be read."""
    if answer is None or not isinstance(answer.get("projects"), list):
        return None
    for project in answer["projects"]:
        if isinstance(project, dict) and project.get("key") == key:
            liveness = project.get("liveness")
            value = liveness.get("tombstoneAfterMs") if isinstance(liveness, dict) else None
            if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
                return int(value)
            return DEFAULT_LOST_AFTER_MS
    return None


def _registered_role(answer, agent):
    if answer is None or not isinstance(answer.get("agents"), list):
        return None
    for row in answer["agents"]:
        if isinstance(row, dict) and row.get("agentId") == agent:
            role = row.get("role")
            return role if isinstance(role, str) and role.strip() else None
    return None


def _orchestrators(session):
    return session.get("role") == "ORCHESTRATOR" or session.get("actor") == "orchestrator"


def _open_session(reading) -> dict | None:
    session = reading.session
    return session if isinstance(session, dict) and session.get("status") in _OPEN else None


def _reading_for(verb):
    """This call's reading when `verb` is the verb it was made for."""
    reading = _READING
    if reading is None or reading.verb != verb:
        return None
    return reading


# ── What an answer says from it ─────────────────────────────────────────────

def due_line(verb):
    """The report line `verb`'s answer offers, its ids filled in; None when
    none is due or the board could not say."""
    reading = _reading_for(verb)
    if reading is None or dispatcher_reports() or reading.session == UNKNOWN:
        return None
    session = _open_session(reading)
    option = _core._NEXT.shell_option
    agent = option("--agent", reading.agent)
    if verb == ENDING_VERB:
        if session is None:
            return None
        return (f"session-end {option('--session', session['id'])} {agent} "
                f"--end-state done — the "
                f"session's end, when a dispatcher does not report it")
    if verb not in OFFERING_VERBS and verb != HOME_VERB:
        return None
    if session is not None:
        return (f"session-state {option('--session', session['id'])} {agent} "
                f"--state working — the "
                f"session at work, when a dispatcher does not report it")
    role = option("--role", reading.role) if reading.role else "--role <role>"
    return (f"session-start {agent} {role} — the session's "
            f"start, when a dispatcher does not report it")


def silence_warning(verb):
    """The warning of silence `verb`'s answer carries, or None."""
    reading = _reading_for(verb)
    if reading is None or dispatcher_reports():
        return None
    session = _open_session(reading)
    if session is None or _orchestrators(session) or reading.lost_after_ms is None:
        return None
    silent, lost_after = reading.silent_s or 0, reading.lost_after_ms // 1000
    if silent * 1000 < reading.lost_after_ms / 2:
        return None
    command = (f"session-state {_core._NEXT.shell_option('--session', session['id'])} "
               f"--state working")
    if silent >= lost_after or session.get("status") == "abandoned":
        detail = (f"silent for {silent} s, so the board took the session for lost; "
                  f"{command} brings it back")
    else:
        detail = (f"silent for {silent} s; the board takes the session for lost "
                  f"after {lost_after} s: {command}")
    return {"code": SILENCE_WARNING_CODE, "detail": detail}


def caller_object():
    """The home view's `caller`, or None when it was given no id."""
    reading = _reading_for(HOME_VERB)
    if reading is None:
        return None
    session = reading.session
    caller = {"agentId": reading.agent, "session": session, "state": None,
              "message": None, "spend": None, "silentFor": None}
    if isinstance(session, dict):
        latest = session.get("latestState")
        latest = latest if isinstance(latest, dict) else {}
        spend = session.get("spend")
        spend = spend if isinstance(spend, dict) else {}
        caller.update({
            "session": {"id": session["id"], "status": session["status"],
                        "role": session.get("role")},
            "state": latest.get("state"),
            "message": latest.get("message"),
            "spend": ({"tokens": spend.get("tokens"), "costUsd": spend.get("costUsd")}
                      if spend else None),
            "silentFor": reading.silent_s,
        })
    return caller
