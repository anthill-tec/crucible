"""The fixtures the plan-quota suites share: the `quota` verb's contract (its
route, its flags and the body it sends) and a recording double of the board
that answers the quota route beside the four session routes.

Not a test module: it holds no `TestCase`.

THE CONTRACT the suites pin, on every client:

- `quota --agent <id> --provider <provider> --plan <plan> --window <name>
  --used-percent <n> --resets-at <ms>` reports one window of a provider plan
  by flags; `quota --agent <id> --report <file|->` reports one window or
  several, as a JSON object holding the session report schema's `version`,
  `provider`, `plan` and `windows`, each window `{name, usedPercent,
  resetsAt}`. The schema describes the report under its `quota` verb.
- Either way it posts one `POST /api/v2/quota` with exactly `projectKey`,
  `agentId` (the `--agent` given), `provider`, `plan` and `windows`, the
  windows in the order given, `usedPercent` as a number and `resetsAt` as a
  whole number of epoch milliseconds; nothing else is sent, before or after.
- It answers `verb: quota`, `ok` and the board's `changed`.
- What the board refuses (a text that is empty or only blanks, a window with
  no name or a name given twice, a share used below 0 or not a number, a
  reset that is not a whole number of 0 or more, no window at all, a field
  the report does not take) the client refuses before anything is sent, with
  the usage exit and an error naming the flag or the field. What the board
  refuses of a report the client sent answers the board's error and help,
  with exit 1.

THE BOARD DOUBLE answers the quota route the way `src/v2.ts`'s
`handleQuotaReport` does on success (201 `{ok: true, changed: true}`), the
session routes as `SessionBoard` does, and anything else 404. The quota
route may be scripted to answer otherwise (`answer_quota(status, body)`).
"""

from tests.client.session_verbs_harness import SessionBoard

#: The verb, and the board route it posts to.
QUOTA_VERB = "quota"
QUOTA_ROUTE = "/api/v2/quota"

#: The flags that give one window by flags, besides `--agent`, and the body
#: field each sets: a top-level field, or a field of the one window.
QUOTA_FLAGS = (
    ("--provider", ("provider",)),
    ("--plan", ("plan",)),
    ("--window", ("windows", "name")),
    ("--used-percent", ("windows", "usedPercent")),
    ("--resets-at", ("windows", "resetsAt")),
)


def quota_argv(agent=None, **fields):
    """The argv giving one window by flags: `--agent <agent>` when given, then
    one flag per field given, by its body name (`provider`, `plan`, `name`,
    `usedPercent`, `resetsAt`), each as text."""
    argv = [] if agent is None else ["--agent", str(agent)]
    for flag, path in QUOTA_FLAGS:
        key = path[-1]
        if key in fields:
            argv += [flag, str(fields[key])]
    return argv


class QuotaBoard(SessionBoard):
    """`SessionBoard`, answering the quota route too."""

    def _answer_for(self, method, path, body):
        if method == "POST" and path == QUOTA_ROUTE and path not in self._scripted:
            return 201, {"ok": True, "changed": True}
        return super()._answer_for(method, path, body)

    def answer_quota(self, status, body):
        """Script the quota route to answer `status` with `body`."""
        self._scripted[QUOTA_ROUTE] = (status, body)

    def reports(self):
        """The bodies posted to the quota route."""
        with self._lock:
            return [body for method, path, body in self.requests
                    if method == "POST" and path == QUOTA_ROUTE]


__all__ = ["QUOTA_FLAGS", "QUOTA_ROUTE", "QUOTA_VERB", "QuotaBoard", "quota_argv"]
