"""Faults at the transport, and what a refused answer owes its caller about
sending the same call again: the field `resend` beside `error`.

Not a test module: it holds no `TestCase`.

THE RULE (`expected_resend`), from what happened at the transport and the
status, never from the words of `error`:

- `no`: the call was wrong (exit 2), the client refused it before anything
  was sent, the board answered 4xx, or the run was filed (tests that ran and
  failed are no refusal of the board).
- `yes`: the board was never reached (refused connection, unknown host,
  connect timed out), it answered 503 busy (nothing stored), or only a read
  failed for want of an answer (reading again harms nothing).
- `check`: a write was sent and no answer came, or only part of one (read
  timed out, connection cut, an answer that is no JSON, any other 5xx); or a
  command of several calls stored one and a later call failed.

Each request a client makes is put in one class (`STORED`, `REFUSED`,
`BUSY`, `NEVER`, `LOST`), and the rule reads the classes in order.

TWO BOARDS THAT BEHAVE SO:

- `FaultyTransport` stands in for `urllib.request.urlopen`, the one call
  every request of a client passes through, and fails every request the same
  way (`UNIT_FAULTS`): no socket is opened. It records each request with its
  class.
- `FaultProxy` is a real loopback socket in front of a real board, that does
  to each request what its `plan` says: forward it, answer a status of its
  own, close with no answer, answer part of an answer, hold the connection
  and never answer, answer a page that is no JSON; and it may stop listening
  after a fault, so that every later connection is refused. It records each
  request with its class.

`StoreLock` takes the write lock of a real board's store, as another process
would, so the board's writes wait out `store_lock_wait_ms` and are answered
503.
"""

import contextlib
import email.message
import http.client
import io
import json
import socket
import socketserver
import sqlite3
import threading
import time
import urllib.error
import urllib.parse

#: The three words `resend` takes.
RESEND_WORDS = ("yes", "no", "check")

#: The classes of one request.
STORED = "stored"      # answered 2xx: what it wrote was stored
REFUSED = "refused"    # answered 4xx
BUSY = "busy"          # answered 503: nothing stored
NEVER = "never"        # never reached the board
LOST = "lost"          # sent, and no answer came, or only part of one

#: The board's own busy answer (`busyAnswer`, src/server.ts).
BUSY_BODY = {"ok": False, "error": "the board was busy: another process held its "
                                   "store; nothing was stored, send it again"}

#: A 4xx in the board's own shape.
REFUSAL_BODY = {"ok": False, "error": "a scripted refusal of the board",
                "help": ["status"]}


#: Writes whose storing never makes the whole command unsafe to send again:
#: an agent's heartbeat says only that it is alive.
HARMLESS_WRITES = ("/api/v2/agents/heartbeat",)


def is_write(method, path=""):
    """Whether a request may store something that sending it again would
    store twice: any method but GET, a heartbeat excepted."""
    route = str(path).split("?")[0]
    return str(method).upper() != "GET" and route not in HARMLESS_WRITES


def is_caller_session_read(method, path):
    """Whether a request is the caller's session read, a GET of
    `/api/v2/projects/<key>/sessions` carrying `newestOf`: it is no part of
    the command, and never counts."""
    route, _sep, query = str(path).partition("?")
    return (str(method).upper() == "GET" and route.startswith("/api/v2/projects/")
            and route.endswith("/sessions")
            and "newestOf" in urllib.parse.parse_qs(query, keep_blank_values=True))


def beyond_the_callers_session_read(requests):
    """`requests` with the caller's session reads left out, in order; each is
    a `(method, path)` pair or a record with `method` and `path`."""
    def method_and_path(request):
        if isinstance(request, dict):
            return request.get("method"), request.get("path")
        return request[0], request[1]
    return [r for r in requests if not is_caller_session_read(*method_and_path(r))]


def expected_resend(attempts, refused_before_sending=False, filed=False,
                    unseen_failure=False):
    """The word `resend` owes an `ok: false` answer, from `attempts`, the
    `(method, class)` or `(method, class, path)` of each request the command
    made, in order."""
    return _expected([(a[0], a[1], a[2] if len(a) > 2 else "") for a in attempts],
                     refused_before_sending, filed, unseen_failure)


def _expected(attempts, refused_before_sending, filed, unseen_failure):
    """`expected_resend` over `(method, class, path)` triples.

    `refused_before_sending`: a wrong call, or a refusal of the client's own.
    `filed`: the run or gate was filed (its tests failed). `unseen_failure`:
    the command failed on a call nobody saw (a connection refused after the
    last one recorded)."""
    if refused_before_sending or filed:
        return "no"
    attempts = list(attempts)
    if unseen_failure:
        attempts.append(("?", NEVER, ""))
    failed = [cls for _m, cls, _p in attempts if cls != STORED]
    if not failed:
        return "no"
    stored = False
    for method, cls, path in attempts:
        if is_write(method, path) and cls == LOST:
            return "check"
        if cls != STORED and stored:
            return "check"
        if is_write(method, path) and cls == STORED:
            stored = True
    return {REFUSED: "no", BUSY: "yes", NEVER: "yes", LOST: "yes"}[failed[-1]]


def class_of_status(status):
    if 200 <= status < 300:
        return STORED
    if status == 503:
        return BUSY
    if 400 <= status < 500:
        return REFUSED
    return LOST


# ── the transport double ──────────────────────────────────────────────────────

class _Answer:
    """What `http_request` reads of `urlopen`'s answer."""

    def __init__(self, status, body=b"", cut=False):
        self.status = status
        self._body = body
        self._cut = cut

    def read(self):
        if self._cut:
            raise http.client.IncompleteRead(self._body[:7], len(self._body) - 7)
        return self._body

    def close(self):
        return None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _http_error(url, status, body, headers=None):
    message = email.message.Message()
    for name, value in (headers or {}).items():
        message[name] = value
    return urllib.error.HTTPError(url, status, "scripted", message,
                                  io.BytesIO(json.dumps(body).encode()))


def _refused_connection(url):
    raise urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))


def _unknown_host(url):
    raise urllib.error.URLError(socket.gaierror(-2, "Name or service not known"))


def _connect_timed_out(url):
    raise urllib.error.URLError(TimeoutError("timed out"))


def _busy(url):
    raise _http_error(url, 503, BUSY_BODY, {"Retry-After": "1"})


def _status(code):
    def fail(url):
        raise _http_error(url, code, REFUSAL_BODY if code < 500 else
                          {"ok": False, "error": f"a scripted {code}"})
    return fail


def _read_timed_out(url):
    raise TimeoutError("timed out")


def _connection_cut(url):
    raise http.client.RemoteDisconnected("Remote end closed connection without response")


def _connection_reset(url):
    raise ConnectionResetError(104, "Connection reset by peer")


def _cut_short(url):
    return _Answer(200, json.dumps({"ok": True, "changed": True}).encode(), cut=True)


def _no_json(url):
    return _Answer(200, b"<html><body>a proxy's own page</body></html>")


#: Each fault `FaultyTransport` can make: `name: (class, what urlopen does)`.
UNIT_FAULTS = {
    "a refused connection": (NEVER, _refused_connection),
    "an unknown host": (NEVER, _unknown_host),
    "a connect that timed out": (NEVER, _connect_timed_out),
    "a busy board (503)": (BUSY, _busy),
    "a 400": (REFUSED, _status(400)),
    "a 404": (REFUSED, _status(404)),
    "a 409": (REFUSED, _status(409)),
    "a read that timed out": (LOST, _read_timed_out),
    "a connection cut with no answer": (LOST, _connection_cut),
    "a connection reset": (LOST, _connection_reset),
    "an answer cut short": (LOST, _cut_short),
    "an answer that is no JSON": (LOST, _no_json),
    "a 500": (LOST, _status(500)),
    "a 502": (LOST, _status(502)),
}


def answered_with(status, body):
    """A fault that answers `status` with `body` (a dict), whatever its words."""
    def fail(url):
        raise _http_error(url, status, body, {"Retry-After": "1"} if status == 503 else None)
    return class_of_status(status), fail


class FaultyTransport:
    """`urllib.request.urlopen` failing every request with `fault`, a name of
    `UNIT_FAULTS` (or a `(class, what urlopen does)` pair, `answered_with`).
    `requests` holds each one, `{method, route, query, timeout, cls}`."""

    def __init__(self, fault):
        self.fault = fault
        self.cls, self._do = UNIT_FAULTS[fault] if isinstance(fault, str) else fault
        self.requests = []

    def urlopen(self, request, timeout=None, **_kwargs):
        url = request.full_url if hasattr(request, "full_url") else str(request)
        method = request.get_method() if hasattr(request, "get_method") else "GET"
        parts = urllib.parse.urlsplit(url)
        self.requests.append({"method": method, "route": parts.path,
                              "query": urllib.parse.parse_qs(parts.query),
                              "timeout": timeout, "cls": self.cls})
        return self._do(url)

    def attempts(self):
        return [(r["method"], r["cls"], r["route"]) for r in self.requests]


# ── the fault proxy ──────────────────────────────────────────────────────────

FORWARD = "forward"            # to the board, its answer relayed
DROP = "drop"                  # read, never forwarded, closed with no answer
FORWARD_DROP = "forward-drop"  # forwarded (so stored), closed with no answer
CUT = "cut"                    # forwarded, its answer cut short
HANG = "hang"                  # read, never forwarded, never answered
NOT_JSON = "not-json"          # read, never forwarded, a page that is no JSON

#: What the proxy's plan may say besides those: `("status", code, body)`.
STATUS = "status"

_RESERVED_PORTS = (3849, 3850, 39877)


class _Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True
    block_on_close = False


class FaultProxy:
    """A loopback proxy to `upstream` (a real board's base URL). For each
    request, `plan(index, method, path)` answers what to do with it:
    `FORWARD`, `DROP`, `FORWARD_DROP`, `CUT`, `HANG`, `NOT_JSON` or
    `(STATUS, code, body dict)`. With `stop_after_fault`, the proxy stops
    listening as soon as a request is not simply forwarded, so every later
    connection is refused; `stop_before(index)` does so before the request
    of that index could connect. `records` holds each request seen,
    `{index, method, path, action, status, cls}`."""

    def __init__(self, upstream, plan=None, stop_after_fault=False):
        self.upstream = urllib.parse.urlsplit(upstream)
        self.plan = plan or (lambda index, method, path: FORWARD)
        self.stop_after_fault = stop_after_fault
        #: Stop listening once the request of this index is answered.
        self.stop_after_index: int | None = None
        self.records = []
        self._lock = threading.Lock()
        self._release = threading.Event()
        self._stopped = threading.Event()
        proxy = self

        class _Handler(socketserver.StreamRequestHandler):
            def handle(self):
                proxy._handle(self)

        for _ in range(20):
            server = _Server(("127.0.0.1", 0), _Handler)
            if server.server_address[1] not in _RESERVED_PORTS:
                break
            server.server_close()
        else:
            raise RuntimeError("no free proxy port outside the reserved ones")
        self._server = server
        self._port = int(server.server_address[1])
        self.url = f"http://127.0.0.1:{self._port}"
        self._thread = threading.Thread(target=server.serve_forever, daemon=True)
        self._thread.start()

    # -- what was asked -------------------------------------------------------

    def attempts(self, since=0):
        """`(method, class, path)` of each request from index `since` on
        that was answered or faulted."""
        with self._lock:
            return [(r["method"], r["cls"], r["path"]) for r in self.records[since:]
                    if "cls" in r]

    def mark(self):
        """The index the next request will have."""
        with self._lock:
            return len(self.records)

    def answers(self, since=0):
        """`(method, path, status, decoded answer)` of each forwarded request."""
        with self._lock:
            return [(r["method"], r["path"], r.get("status"), r.get("answer"))
                    for r in self.records[since:] if "answer" in r]

    def routes(self):
        with self._lock:
            return [(r["method"], r["path"].split("?")[0]) for r in self.records]

    # -- the requests ---------------------------------------------------------

    def _read_request(self, handler):
        line = handler.rfile.readline(65537).decode("latin-1").strip()
        if not line:
            return None
        method, path, _version = (line.split(" ") + ["", ""])[:3]
        headers = {}
        while True:
            header = handler.rfile.readline(65537).decode("latin-1")
            if header in ("\r\n", "\n", ""):
                break
            name, _, value = header.partition(":")
            headers[name.strip().lower()] = value.strip()
        length = int(headers.get("content-length") or 0)
        body = handler.rfile.read(length) if length else None
        return method, path, body

    def _forward(self, method, path, body):
        connection = http.client.HTTPConnection(self.upstream.hostname or "127.0.0.1",
                                                self.upstream.port, timeout=60)
        try:
            connection.request(method, path, body=body,
                               headers={"Content-Type": "application/json"})
            answer = connection.getresponse()
            return answer.status, answer.read(), answer.getheader("Retry-After")
        finally:
            connection.close()

    @staticmethod
    def _write(handler, status, payload, retry_after=None, declared=None,
               content_type="application/json"):
        reason = http.client.responses.get(status, "Answer")
        head = [f"HTTP/1.1 {status} {reason}", f"Content-Type: {content_type}",
                f"Content-Length: {declared if declared is not None else len(payload)}",
                "Connection: close"]
        if retry_after:
            head.append(f"Retry-After: {retry_after}")
        try:
            handler.wfile.write(("\r\n".join(head) + "\r\n\r\n").encode("latin-1"))
            handler.wfile.write(payload)
            handler.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            # The client hung up before its answer came back: nothing to
            # answer, and what was recorded stays. Any other error still prints.
            return

    def _handle(self, handler):
        request = self._read_request(handler)
        if request is None:
            return
        method, path, body = request
        with self._lock:
            index = len(self.records)
            record = {"index": index, "method": method, "path": path}
            self.records.append(record)
        action = self.plan(index, method, path)
        status = None
        if action == FORWARD:
            status, payload, retry = self._forward(method, path, body)
            cls = class_of_status(status)
            try:
                answer = json.loads(payload)
            except ValueError:
                answer = None
            record.update(action=action, status=status, cls=cls, answer=answer)
            if self.stop_after_index is not None and index >= self.stop_after_index:
                self.stop_listening()
            self._write(handler, status, payload, retry)
            return
        if isinstance(action, tuple) and action[0] == STATUS:
            _tag, status, answer = action
            cls = class_of_status(status)
            record.update(action=STATUS, status=status, cls=cls)
            self._after_fault()
            self._write(handler, status, json.dumps(answer).encode(),
                        "1" if status == 503 else None)
            return
        record.update(action=action, status=None, cls=LOST)
        if action in (FORWARD_DROP, CUT):
            status, payload, _retry = self._forward(method, path, body)
            record["status"] = status
            self._after_fault()
            if action == CUT:
                self._write(handler, status, payload[: max(1, len(payload) // 2)],
                            declared=len(payload) + 64)
            return
        self._after_fault()
        if action == HANG:
            self._release.wait(120)
            return
        if action == NOT_JSON:
            self._write(handler, 200, b"<html><body>a proxy's own page</body></html>",
                        content_type="text/html")
            return
        # DROP: read and closed with no answer.

    def _after_fault(self):
        if self.stop_after_fault:
            self.stop_listening()

    def stop_listening(self):
        """Stop listening, for good, before anything more is answered: every
        later connection is refused, from the first moment to the last.

        The listening socket is shut down, not closed: a close leaves the
        socket accepting into its backlog while the serving thread still
        polls it, and a connection taken there is reset, not refused. Shut
        down, it refuses at once; it stays bound, so no other server can
        take the port, until `close()`. This returns only once a fresh
        connection to the port is refused."""
        if self._stopped.is_set():
            return
        self._stopped.set()
        with contextlib.suppress(OSError):
            self._server.socket.shutdown(socket.SHUT_RDWR)
        threading.Thread(target=self._server.shutdown, daemon=True).start()
        if not wait_for(self._refuses, seconds=10):
            raise RuntimeError(f"the proxy at {self.url} still takes connections")

    def _refuses(self):
        """True when a connection to the proxy's port is refused."""
        try:
            probe = socket.create_connection(("127.0.0.1", self._port), timeout=1)
        except ConnectionRefusedError:
            return True
        except OSError:
            return False
        probe.close()
        return False

    def close(self):
        self._release.set()
        if not self._stopped.is_set():
            self._stopped.set()
            self._server.shutdown()
        self._server.server_close()


def fault_everything(action):
    """A plan that does `action` to every request."""
    return lambda index, method, path: action


# ── a store held by another process ─────────────────────────────────────────

class StoreLock:
    """The write lock of the store at `db_path`, held by a second connection
    as another process would hold it, until `release()`."""

    def __init__(self, db_path):
        self._db = sqlite3.connect(str(db_path), timeout=5, isolation_level=None,
                                   check_same_thread=False)
        self._db.execute("BEGIN IMMEDIATE")

    def release(self):
        if self._db is not None:
            self._db.execute("ROLLBACK")
            self._db.close()
            self._db = None


def wait_for(predicate, seconds=10.0, step=0.02):
    """Poll `predicate` until it holds or `seconds` pass; its last value."""
    deadline = time.monotonic() + seconds
    value = predicate()
    while not value and time.monotonic() < deadline:
        time.sleep(step)
        value = predicate()
    return value


__all__ = [
    "BUSY", "BUSY_BODY", "CUT", "DROP", "FORWARD", "FORWARD_DROP", "FaultProxy",
    "FaultyTransport", "HANG", "LOST", "NEVER", "NOT_JSON", "REFUSAL_BODY", "REFUSED",
    "RESEND_WORDS", "STATUS", "STORED", "StoreLock", "UNIT_FAULTS", "answered_with",
    "beyond_the_callers_session_read", "class_of_status", "is_caller_session_read",
    "expected_resend", "fault_everything", "is_write", "wait_for",
]
