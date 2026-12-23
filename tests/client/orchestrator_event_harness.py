"""The fixtures the orchestrator-event suites share: the verb's contract (its
route, its flags and the body it sends) and a recording double of the board
that answers the event route beside the four session routes.

Not a test module: it holds no `TestCase`.

THE CONTRACT the suites pin, on every client:

- `orchestrator-event --agent <id> --type <type> --text <text> [--cycle <id>]
  [--cr <cr>] [--at <ms>]` posts one `POST /api/v2/orchestrator-events` with
  `projectKey`, `reporter` (the `--agent` given), `type` and `text`, and
  `cycleId`, `cr` and `at` only when given, `cycleId` and `at` as numbers;
  nothing else is sent, before or after.
- It answers `verb`, `ok`, `changed`, the event's `id` and the board's `help`.

THE BOARD DOUBLE answers the event route the way `src/v2.ts`'s
`handleOrchestratorEventPost` does on success (201 `{ok, changed, id, help}`),
the session routes as `SessionBoard` does, and anything else 404. The event
route may be scripted to answer otherwise (`answer_event(status, body)`).
"""

from tests.client.session_verbs_harness import SessionBoard

#: The verb, and the board route it posts to.
EVENT_VERB = "orchestrator-event"
EVENT_ROUTE = "/api/v2/orchestrator-events"

#: The id the scripted board gives a recorded event.
RECORDED_EVENT = 41

#: The help the scripted board attaches to a recorded event.
EVENT_HELP = ["GET /api/v2/projects/<key>/orchestrator-events — the project's events, newest first"]

#: The verb's flags besides `--agent`, and the body key each sets.
EVENT_FLAGS = (
    ("--type", "type"),
    ("--text", "text"),
    ("--cycle", "cycleId"),
    ("--cr", "cr"),
    ("--at", "at"),
)


def event_argv(reporter=None, **fields):
    """The argv giving an event: `--agent <reporter>` when given, then one
    flag per body field given (`type`, `text`, `cycleId`, `cr`, `at`)."""
    argv = [] if reporter is None else ["--agent", str(reporter)]
    for flag, key in EVENT_FLAGS:
        if key in fields:
            argv += [flag, str(fields[key])]
    return argv


class EventBoard(SessionBoard):
    """`SessionBoard`, answering the event route too."""

    def _answer_for(self, method, path, body):
        if method == "POST" and path == EVENT_ROUTE and path not in self._scripted:
            return 201, {"ok": True, "changed": True, "id": RECORDED_EVENT,
                         "help": EVENT_HELP}
        return super()._answer_for(method, path, body)

    def answer_event(self, status, body):
        """Script the event route to answer `status` with `body`."""
        self._scripted[EVENT_ROUTE] = (status, body)

    def events(self):
        """The bodies posted to the event route."""
        with self._lock:
            return [body for method, path, body in self.requests
                    if method == "POST" and path == EVENT_ROUTE]


__all__ = ["EVENT_FLAGS", "EVENT_HELP", "EVENT_ROUTE", "EVENT_VERB", "EventBoard",
           "RECORDED_EVENT", "event_argv"]
