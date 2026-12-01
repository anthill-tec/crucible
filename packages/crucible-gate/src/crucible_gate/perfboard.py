"""Capture a Perfboard Studio layout's check results into committed files.

``python -m crucible_gate.perfboard capture <document> <results dir>
[--height-limit-mm N] [--agent ID] [--project-dir DIR] [--netlist NET]``
starts the Perfboard Studio MCP server (``perfboard-studio-mcp``) headless
over stdio, opens the document, asks it for ``run_lvs``, ``run_drc``,
``run_erc`` and ``check_heights``, and writes each tool's answer, verbatim, as
``<results dir>/<tool>.json``.

With ``--netlist``, once those five answers are in, the capture asks the open
document for its nets (``get_nets``), imports the netlist into it
(``import_netlist``), asks for its nets again, and never saves the document.
The two answers are compared as net name -> set of ``REF.PIN`` and written as
a sixth file, ``netlist_import.json``, whose ``result`` is ``{"matches",
"missing", "extra", "changed"}``: ``missing`` names the nets only the netlist
holds, ``extra`` those only the document held, ``changed`` those both hold with
other pins. Because DRC, ERC and the heights are captured first, the import
cannot change what they read.

Each file is a JSON object with sorted keys and a trailing newline: ``format``
(``crucible-perfboard-result/2``), ``tool``, ``arguments``,
``perfboard_studio_version`` (the server's ``serverInfo.version``, else
``open_document``'s ``status.version``, else null), ``document`` (relative to
the project dir), ``document_sha256``, ``netlist`` (relative to the project
dir), ``netlist_digest`` (the digest of its canonical form) and
``netlist_tool`` (the tool string its header states, verbatim, read apart
from the canonical form so it never moves the digest) -- all three null
without ``--netlist`` -- ``captured_at`` (ISO-8601 UTC), ``captured_by`` and
``result``. ``netlist_tool`` is an optional key of the format: a file without
it is read as null, and the format stays ``/2``. When the server's
``serverInfo.version`` differs, as a plain string, from this interpreter's
installed ``perfboard-studio``, the capture says so on stderr, naming both,
and still writes every file and exits 0. Every path in ``arguments`` is
relative to the project dir too: the server is started in the project dir
and handed project-relative paths, so the files hold no capturer's absolute
path. The files are written to a temporary directory; the earlier results
dir is moved aside, the new one renamed into its place and the earlier one
then removed, so a failed capture leaves an earlier results dir as it was.

Exit status: 0 on success; 2 for a document or netlist that cannot be read, a
netlist that is not a KiCad netlist, or an unknown sub-command; 3 when
``open_document`` does not answer ``ok: true``; 5 when the server cannot be
found or started, answers an incompatible protocol version, reports a tool
error (``import_netlist``'s among them), answers ``get_nets`` with something
other than nets, refuses the height limit, or exits or stops answering
mid-call, or when the results dir cannot be written. The server is shut down
in every case.

``python -m crucible_gate.perfboard ingest --document <document> --results
<results dir> [--height-limit-mm N] [--netlist NET]`` reads those files back -- it starts no
server -- and reports seven checks through ``crucible_gate.check``, in this
order: ``lvs-matches-schematic``, ``lvs-no-opens``, ``lvs-no-shorts``,
``lvs-no-floating-copper`` (``run_lvs``), ``drc-no-errors`` (``run_drc``),
``erc-no-errors`` (``run_erc``) and ``heights-under-limit``
(``check_heights``). Each file is checked before its checks are: a missing
results dir fails all seven, and a missing file, one that does not parse,
states another ``format``, lacks a key or was captured for another document
digest fails the checks that read it, each naming the capture command. No
check is ever skipped. DRC warnings are passing steps of ``drc-no-errors``.
When ``run_lvs.json``'s ``perfboard_studio_version`` differs, as a plain
string and never ordered, from the installed ``perfboard-studio``
distribution's, or is null, ``lvs-matches-schematic`` carries one passing
step saying so and naming the re-capture; equal versions, and no installed
distribution beside a recorded version, add no step. ``netlist_tool`` is
never compared.
With ``--height-limit-mm`` the results must have been captured under the same
limit, and the tallest part must not exceed it. With ``--netlist NET`` (the
netlist the board declares) every file must have been captured from NET at the
same project-relative path and with the same circuit digest, else it is stale
and fails its checks, each naming the re-import through Perfboard Studio and
the capture command with ``--netlist``; and ``lvs-matches-schematic`` also
fails when ``netlist_import.json`` records an import that did not match the
document, naming the differing nets. It also compares the parts the ``.perf``
document holds (its ``components``) with those the netlist names: a part the
netlist names that the document lacks, holds unplaced (no ``anchor``, or a
null one) or holds at another value -- compared as plain strings -- fails
``lvs-matches-schematic``, and so do a ``ref`` the document holds more than
once and a document with no ``components`` list of objects each with a string
``ref``; the failure names the parts and the edit to make in Perfboard Studio,
and a net fault beside it is reported in the same one failure, each piece of
advice stated once. A part the netlist does not name is a passing step naming
it, and no step is reported beside a failure. Footprints, ``lib`` and
``part`` are not compared. The parts are read from the document, never from a
result file, so the format stays ``/2``. The ingest exits 1 when a
check fails, else 0. Standard library only.
"""

import argparse
import contextlib
import datetime
import hashlib
import importlib.metadata
import json
import os
import queue
import re
import secrets
import shlex
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from types import TracebackType
from typing import IO, Any

from crucible_gate import __version__, check

__all__ = [
    "CaptureError",
    "McpStdioClient",
    "NetlistUnreadable",
    "canonical_netlist",
    "capture",
    "ingest",
    "main",
    "netlist_digest",
]

#: The ``format`` every result file states.
RESULT_FORMAT = "crucible-perfboard-result/2"

#: The executable name of Perfboard Studio's MCP server.
SERVER_NAME = "perfboard-studio-mcp"

#: The MCP protocol version this client asks for.
PROTOCOL_VERSION = "2025-06-18"

#: The MCP protocol versions this client accepts in the server's answer.
ACCEPTED_PROTOCOL_VERSIONS = frozenset({"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"})

#: Seconds to wait for the server's answer to one request.
CALL_TIMEOUT_S = 120.0

#: Seconds to wait for the server to exit once its stdin is closed.
SHUTDOWN_TIMEOUT_S = 5.0

#: The check tools, in the order they are called after ``open_document``.
CHECK_TOOLS = ("run_lvs", "run_drc", "run_erc")

#: The result file (without ``.json``) holding the netlist import's comparison.
NETLIST_IMPORT = "netlist_import"

EXIT_DOCUMENT = 2
EXIT_NOT_OPENED = 3
EXIT_SERVER = 5

_CLIENT_NAME = "crucible-gate"
_HEADLESS_DROPPED = ("DISPLAY", "WAYLAND_DISPLAY")
_EOF = object()


class CaptureError(Exception):
    """A capture that cannot go on; ``code`` is the exit status it ends with."""

    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code


class NetlistUnreadable(ValueError):
    """A text ``canonical_netlist`` cannot reduce to a KiCad netlist; its
    message names the file the text came from."""


# One s-expression token: a quoted string (with its escapes), a parenthesis,
# or a bare atom.
_SEXP_TOKEN = re.compile(r'\s*(?:(")((?:[^"\\]|\\.)*)"|([()])|([^\s()"]+))', re.DOTALL)

# What is left of a text once its last token is read: whitespace only.
_SEXP_END = re.compile(r"\s*\Z")


def _sexp(text: str, source: str) -> list:
    """The one top-level list ``text`` holds, as nested lists of strings; a
    text that is not exactly one balanced list raises ``NetlistUnreadable``."""
    stack: list[list] = []
    top: list | None = None
    at = 0
    while not _SEXP_END.match(text, at):
        match = _SEXP_TOKEN.match(text, at)
        if match is None or top is not None:
            raise NetlistUnreadable(
                f"{source} is not a KiCad netlist: it does not parse as one "
                f"s-expression (at character {at})"
            )
        at = match.end()
        quoted, paren, atom = match.group(1), match.group(3), match.group(4)
        if paren == "(":
            stack.append([])
        elif paren == ")":
            if not stack:
                raise NetlistUnreadable(
                    f"{source} is not a KiCad netlist: it closes a list it "
                    f"never opened (at character {at})"
                )
            done = stack.pop()
            if stack:
                stack[-1].append(done)
            else:
                top = done
        elif not stack:
            raise NetlistUnreadable(
                f"{source} is not a KiCad netlist: it holds text outside any list (at character {at})"
            )
        else:
            stack[-1].append(re.sub(r"\\(.)", r"\1", match.group(2)) if quoted else atom)
    if stack or top is None:
        raise NetlistUnreadable(
            f"{source} is not a KiCad netlist: it ends inside an unclosed list or holds no list at all"
        )
    return top


def _sexp_children(node: list, head: str) -> list[list]:
    """Each list in ``node`` whose first item is ``head``."""
    return [child for child in node[1:] if isinstance(child, list) and child and child[0] == head]


def _sexp_value(node: list, head: str) -> str:
    """The first atom of ``node``'s first ``head`` list ("" when it has none)."""
    for child in _sexp_children(node, head):
        if len(child) > 1 and isinstance(child[1], str):
            return child[1]
    return ""


def canonical_netlist(text: str, source: str) -> dict:
    """The canonical form of the KiCad netlist ``text``, read from ``source``
    (used only to name it): ``{"components": {ref: {"value", "footprint",
    "lib", "part"}}, "nets": {name: sorted "REF.PIN" list}}``. Its date,
    source, tool, fields, tstamps and sheet are ignored. A text that is not
    an s-expression ``export`` raises ``NetlistUnreadable`` naming ``source``."""
    root = _sexp(text, source)
    if not root or root[0] != "export":
        raise NetlistUnreadable(f"{source} is not a KiCad netlist: its top-level form is not an export")
    components = {}
    for table in _sexp_children(root, "components"):
        for comp in _sexp_children(table, "comp"):
            libsource = (_sexp_children(comp, "libsource") or [["libsource"]])[0]
            components[_sexp_value(comp, "ref")] = {
                "value": _sexp_value(comp, "value"),
                "footprint": _sexp_value(comp, "footprint"),
                "lib": _sexp_value(libsource, "lib"),
                "part": _sexp_value(libsource, "part"),
            }
    nets: dict[str, set[str]] = {}
    for table in _sexp_children(root, "nets"):
        for net in _sexp_children(table, "net"):
            pins = nets.setdefault(_sexp_value(net, "name"), set())
            for node in _sexp_children(net, "node"):
                pins.add(f"{_sexp_value(node, 'ref')}.{_sexp_value(node, 'pin')}")
    return {"components": components, "nets": {name: sorted(pins) for name, pins in nets.items()}}


def _netlist_tool(text: str, source: str) -> str | None:
    """The tool string the KiCad netlist ``text``'s header states
    (``(design (tool "..."))``), verbatim, or None when it states none. Read
    apart from ``canonical_netlist``: the tool that wrote a netlist is no part
    of its circuit, so it never moves the circuit's digest."""
    for design in _sexp_children(_sexp(text, source), "design"):
        tool = _sexp_value(design, "tool")
        if tool:
            return tool
    return None


def netlist_digest(canonical: dict) -> str:
    """The sha256 of ``canonical``, serialised in a fixed order: 64 lowercase
    hex characters."""
    fixed = {
        "components": canonical["components"],
        "nets": {name: sorted(pins) for name, pins in canonical["nets"].items()},
    }
    text = json.dumps(fixed, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class McpStdioClient:
    """An MCP client over a child process's stdin and stdout, one JSON-RPC
    message per line.

    A background thread reads the child's stdout into a queue, so every answer
    is awaited for at most ``timeout`` seconds (``CALL_TIMEOUT_S`` unless
    given). A child that exits, closes its stdout or does not answer in time
    ends the call with a ``CaptureError`` (exit 5) naming the call. The child
    runs in ``cwd`` when one is given."""

    def __init__(
        self,
        argv: list[str],
        env: dict[str, str],
        timeout: float | None = None,
        cwd: Path | None = None,
    ) -> None:
        try:
            self._process = subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                env=env,
                cwd=cwd,
                text=True,
                encoding="utf-8",
            )
        except OSError as error:
            raise CaptureError(EXIT_SERVER, f"cannot start {argv[0]}: {error}") from error
        # Both are pipes, so neither is None.
        self._stdin: IO[str] = self._process.stdin  # type: ignore[assignment]
        self._stdout: IO[str] = self._process.stdout  # type: ignore[assignment]
        self._timeout = CALL_TIMEOUT_S if timeout is None else timeout
        self._next_id = 0
        self._lines: queue.Queue = queue.Queue()
        self._reader = threading.Thread(target=self._read_stdout, daemon=True)
        self._reader.start()

    def __enter__(self) -> "McpStdioClient":
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self.close()

    def initialize(self) -> dict:
        """Run the ``initialize`` handshake and return the server's answer.

        An answer whose protocol version is not one this client accepts ends
        the capture with exit 5 before any tool is called."""
        answer = self.request(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": _CLIENT_NAME, "version": __version__},
            },
            label="initialize",
        )
        version = answer.get("protocolVersion")
        if version not in ACCEPTED_PROTOCOL_VERSIONS:
            raise CaptureError(
                EXIT_SERVER,
                f"initialize: incompatible MCP protocol version {version!r}; "
                f"accepted: {', '.join(sorted(ACCEPTED_PROTOCOL_VERSIONS))}",
            )
        self.notify("notifications/initialized")
        return answer

    def call_tool(self, name: str, arguments: dict) -> Any:
        """Call one tool and return its answer: the structured content when
        the server gives one, otherwise the first text content as JSON. A tool
        error ends the capture with exit 5 naming the tool."""
        answer = self.request("tools/call", {"name": name, "arguments": arguments}, label=name)
        content = answer.get("content") or []
        if answer.get("isError"):
            text = content[0].get("text", "") if content else ""
            raise CaptureError(EXIT_SERVER, f"{name}: {text or 'the tool reported an error'}")
        if "structuredContent" in answer:
            return answer["structuredContent"]
        if not content or "text" not in content[0]:
            raise CaptureError(EXIT_SERVER, f"{name}: the answer carries no content")
        try:
            return json.loads(content[0]["text"])
        except json.JSONDecodeError as error:
            raise CaptureError(EXIT_SERVER, f"{name}: the answer is not JSON: {error}") from error

    def request(self, method: str, params: dict, label: str) -> dict:
        """Send one request and return its ``result``.

        A message carrying a ``method`` is the server's own -- a notification,
        or a request that may reuse this request's id -- and never the answer:
        a ``ping`` is answered ``{}``, any other request refused as an unknown
        method, and a notification skipped. So is an answer to another id."""
        self._next_id += 1
        request_id = self._next_id
        self._send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}, label)
        while True:
            message = self._receive(label)
            if "method" in message:
                self._answer_server_request(message, label)
                continue
            if message.get("id") != request_id:
                continue
            if "error" in message:
                raise CaptureError(EXIT_SERVER, f"{label}: {message['error']}")
            return message.get("result") or {}

    def notify(self, method: str) -> None:
        """Send one notification, which has no id and gets no answer."""
        self._send({"jsonrpc": "2.0", "method": method}, method)

    def close(self) -> None:
        """Close the server's stdin and wait for it to exit, killing it when it
        does not exit in time.

        When something the server started still holds its stdout open, the
        reader thread outlives the wait; its stdout is then left open rather
        than closed under it, since closing would wait on the read the thread
        is blocked in."""
        if not self._stdin.closed:
            # A server that has already gone breaks the pipe; waiting below reaps it.
            with contextlib.suppress(BrokenPipeError):
                self._stdin.close()
        try:
            self._process.wait(SHUTDOWN_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            self._process.kill()
            self._process.wait()
        self._reader.join(SHUTDOWN_TIMEOUT_S)
        if not self._reader.is_alive():
            self._stdout.close()

    def _answer_server_request(self, message: dict, label: str) -> None:
        if "id" not in message:
            return
        if message["method"] == "ping":
            answer: dict = {"jsonrpc": "2.0", "id": message["id"], "result": {}}
        else:
            answer = {
                "jsonrpc": "2.0",
                "id": message["id"],
                "error": {"code": -32601, "message": f"Method not found: {message['method']}"},
            }
        self._send(answer, label)

    def _send(self, message: dict, label: str) -> None:
        try:
            self._stdin.write(json.dumps(message) + "\n")
            self._stdin.flush()
        except (BrokenPipeError, ValueError) as error:
            raise CaptureError(EXIT_SERVER, f"{label}: the server exited") from error

    def _receive(self, label: str) -> dict:
        try:
            line = self._lines.get(timeout=self._timeout)
        except queue.Empty:
            raise CaptureError(
                EXIT_SERVER, f"{label}: the server did not answer within {self._timeout:g}s"
            ) from None
        if line is _EOF:
            raise CaptureError(EXIT_SERVER, f"{label}: the server exited mid-call")
        try:
            message = json.loads(line)
        except json.JSONDecodeError as error:
            raise CaptureError(EXIT_SERVER, f"{label}: the server sent a line that is not JSON: {error}") from error
        if not isinstance(message, dict):
            raise CaptureError(EXIT_SERVER, f"{label}: the server sent a message that is not an object")
        return message

    def _read_stdout(self) -> None:
        # stdout closed under the reader ends the loop; the EOF below ends any pending call.
        with contextlib.suppress(OSError, ValueError):
            for line in self._stdout:
                if line.strip():
                    self._lines.put(line)
        self._lines.put(_EOF)


def capture(
    document: str,
    results: str,
    *,
    height_limit_mm: float | None = None,
    agent: str | None = None,
    project_dir: str | None = None,
    netlist: str | None = None,
) -> Path:
    """Capture every tool's answer for ``document`` into ``results`` and
    return the results dir. Prints one line per tool, then the results dir.

    With ``netlist``, the netlist is then imported into the open, unsaved
    document and the document's nets before and after are compared into a
    sixth record, ``netlist_import``."""
    project = Path(project_dir) if project_dir else Path.cwd()
    project = project.resolve()
    document_path = _within(project, document)
    results_path = _within(project, results)

    try:
        digest = hashlib.sha256(document_path.read_bytes()).hexdigest()
    except OSError as error:
        raise CaptureError(EXIT_DOCUMENT, f"cannot read the document {document}: {error}") from error

    netlist_relative: str | None = None
    netlist_sha: str | None = None
    netlist_tool: str | None = None
    if netlist is not None:
        netlist_path = _within(project, netlist).resolve()
        netlist_relative = os.path.relpath(netlist_path, project)
        try:
            text = netlist_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as error:
            raise CaptureError(EXIT_DOCUMENT, f"cannot read the netlist {netlist}: {error}") from error
        try:
            netlist_sha = netlist_digest(canonical_netlist(text, netlist_relative))
            netlist_tool = _netlist_tool(text, netlist_relative)
        except NetlistUnreadable as error:
            raise CaptureError(EXIT_DOCUMENT, str(error)) from error

    answers = _ask_server(project, document_path, height_limit_mm, netlist_relative)

    captured_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    captured_by = agent or os.environ.get("CRUCIBLE_AGENT_ID") or None
    common = {
        "format": RESULT_FORMAT,
        "perfboard_studio_version": answers.version,
        "document": os.path.relpath(document_path, project),
        "document_sha256": digest,
        "netlist": netlist_relative,
        "netlist_digest": netlist_sha,
        "netlist_tool": netlist_tool,
        "captured_at": captured_at,
        "captured_by": captured_by,
    }
    records = {
        tool: {**common, "tool": tool, "arguments": arguments, "result": result}
        for tool, (arguments, result) in answers.tools.items()
    }
    if answers.netlist_import is not None:
        arguments, result = answers.netlist_import
        records[NETLIST_IMPORT] = {**common, "tool": "import_netlist", "arguments": arguments, "result": result}
    _replace_results(results_path, records)
    for tool in records:
        print(f"{tool}: captured")
    print(results_path)
    split = _server_split(answers.server_version)
    if split is not None:
        print(f"capture: notice: {split}", file=sys.stderr)
    return results_path


def _server_split(server_version: str | None) -> str | None:
    """What to say when the running server states a version (its
    ``serverInfo.version``) other than -- as a plain string, never ordered --
    the capture interpreter's own ``perfboard-studio`` distribution's; None
    when they are equal, the server states none or none is installed."""
    if server_version is None:
        return None
    try:
        installed = importlib.metadata.version(PERFBOARD_STUDIO_DISTRIBUTION)
    except importlib.metadata.PackageNotFoundError:
        return None
    if installed == server_version:
        return None
    return (f"the Perfboard Studio server that ran is {server_version}, but this "
            f"interpreter's {PERFBOARD_STUDIO_DISTRIBUTION} is {installed}; the results "
            f"record {server_version}")


class _Answers:
    """The server's version (``serverInfo``'s, else ``open_document``'s
    status's), the version ``serverInfo`` alone stated, and each tool's
    arguments and answer."""

    def __init__(self, version: str | None) -> None:
        self.version = version
        self.server_version = version
        self.tools: dict[str, tuple[dict, Any]] = {}
        self.netlist_import: tuple[dict, dict] | None = None


def _ask_server(
    project: Path, document: Path, height_limit_mm: float | None, netlist: str | None
) -> _Answers:
    # The server runs in the project dir and opens the document by its
    # project-relative path, so neither the recorded arguments nor the
    # server's answer hold the capturer's absolute path.
    with McpStdioClient([_find_server()], _headless_env(), cwd=project) as client:
        server_info = client.initialize().get("serverInfo") or {}
        answers = _Answers(server_info.get("version"))

        open_arguments = {"path": os.path.relpath(document, project)}
        opened = client.call_tool("open_document", open_arguments)
        if not isinstance(opened, dict) or opened.get("ok") is not True:
            message = opened.get("message") if isinstance(opened, dict) else opened
            raise CaptureError(EXIT_NOT_OPENED, f"open_document: {message}")
        if answers.version is None:
            answers.version = _status_version(opened)
        answers.tools["open_document"] = (open_arguments, opened)

        for tool in CHECK_TOOLS:
            answers.tools[tool] = ({}, client.call_tool(tool, {}))

        height_arguments: dict = {}
        if height_limit_mm is not None:
            height_arguments = {"height_limit_mm": height_limit_mm}
            limited = client.call_tool("set_height_limit", height_arguments)
            if not isinstance(limited, dict) or limited.get("ok") is not True:
                message = limited.get("message") if isinstance(limited, dict) else limited
                raise CaptureError(EXIT_SERVER, f"set_height_limit: {message}")
        answers.tools["check_heights"] = (height_arguments, client.call_tool("check_heights", {}))

        # Only after DRC, ERC and the heights are captured: the import replaces
        # the document's nets, and the document is never saved.
        if netlist is not None:
            before = _nets(client.call_tool("get_nets", {}))
            import_arguments = {"path": netlist}
            imported = client.call_tool("import_netlist", import_arguments)
            # A refused import leaves the nets as they were, so the two
            # answers would agree: the refusal is the capture's failure.
            if not isinstance(imported, dict) or imported.get("ok") is not True:
                why = None
                if isinstance(imported, dict):
                    why = imported.get("description") or imported.get("message")
                raise CaptureError(
                    EXIT_SERVER, f"import_netlist: {netlist} was not imported: {why or imported!r}"
                )
            after = _nets(client.call_tool("get_nets", {}))
            answers.netlist_import = (import_arguments, _compare_nets(before, after))
    return answers


def _status_version(opened: dict) -> str | None:
    """The version ``open_document``'s answer states in its
    ``status.version``, or None."""
    status = opened.get("status")
    version = status.get("version") if isinstance(status, dict) else None
    return version if isinstance(version, str) else None


def _nets(answer: Any) -> dict[str, frozenset[str]]:
    """``get_nets``' answer -- a list of nets, or one the SDK wraps under
    ``result`` -- as net name -> set of ``REF.PIN``; anything else exits 5."""
    nets = answer.get("result") if isinstance(answer, dict) else answer
    if not isinstance(nets, list) or not all(
        isinstance(net, dict) and isinstance(net.get("name"), str) and isinstance(net.get("pins"), list)
        for net in nets
    ):
        raise CaptureError(EXIT_SERVER, f"get_nets: the answer is not a list of nets: {answer!r}")
    return {net["name"]: frozenset(net["pins"]) for net in nets}


def _compare_nets(before: dict[str, frozenset[str]], after: dict[str, frozenset[str]]) -> dict:
    """The document's nets before the import against the netlist's after it:
    ``missing`` names the nets only the netlist holds, ``extra`` those only the
    document held, and ``changed`` those both hold with other pins."""
    missing = sorted(set(after) - set(before))
    extra = sorted(set(before) - set(after))
    changed = sorted(name for name in set(before) & set(after) if before[name] != after[name])
    return {
        "matches": not (missing or extra or changed),
        "missing": missing,
        "extra": extra,
        "changed": changed,
    }


def _within(project: Path, path: str) -> Path:
    candidate = Path(path)
    return candidate if candidate.is_absolute() else project / candidate


def _find_server() -> str:
    # Not resolved: the interpreter's own directory is the venv's bin, even when
    # the interpreter is a symlink to a system Python.
    beside = Path(sys.executable).parent / SERVER_NAME
    if beside.is_file() and os.access(beside, os.X_OK):
        return str(beside)
    on_path = shutil.which(SERVER_NAME)
    if on_path is None:
        raise CaptureError(EXIT_SERVER, f"{SERVER_NAME} not found beside {sys.executable} or on PATH")
    return on_path


def _headless_env() -> dict[str, str]:
    env = {name: value for name, value in os.environ.items() if name not in _HEADLESS_DROPPED}
    env["QT_QPA_PLATFORM"] = "offscreen"
    return env


def _replace_results(results: Path, records: dict[str, dict]) -> None:
    """Write ``records`` beside ``results``, then put them in its place: the
    earlier set is moved aside, the new one renamed in, and only then the
    earlier one removed. Any OS error exits 5 naming the results dir."""
    try:
        _swap_in_results(results, records)
    except OSError as error:
        raise CaptureError(EXIT_SERVER, f"cannot write the results dir {results}: {error}") from error


def _swap_in_results(results: Path, records: dict[str, dict]) -> None:
    if results.exists() and not results.is_dir():
        raise NotADirectoryError(f"{results} is not a directory")
    results.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_hex(8)
    # A plain mkdir, not mkdtemp: the results dir takes the umask's mode, not 0700.
    staging = results.parent / f".{results.name}.capture-{token}"
    staging.mkdir()
    try:
        for tool, record in records.items():
            text = json.dumps(record, sort_keys=True, indent=2, ensure_ascii=False) + "\n"
            (staging / f"{tool}.json").write_text(text, encoding="utf-8")
        if not results.exists():
            staging.rename(results)
            return
        earlier = results.parent / f".{results.name}.earlier-{token}"
        results.rename(earlier)
        try:
            staging.rename(results)
        except BaseException:
            earlier.rename(results)
            raise
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    shutil.rmtree(earlier)


#: The checks the ingest reports, in order: each check's name, the tool whose
#: result file it reads, and the ``result`` keys it needs.
INGEST_CHECKS = (
    ("lvs-matches-schematic", "run_lvs", ("matches_schematic", "matched_nets", "schematic_nets", "issues")),
    ("lvs-no-opens", "run_lvs", ("opens", "issues")),
    ("lvs-no-shorts", "run_lvs", ("shorts", "issues")),
    ("lvs-no-floating-copper", "run_lvs", ("issues",)),
    ("drc-no-errors", "run_drc", ("errors", "violations")),
    ("erc-no-errors", "run_erc", ("errors", "findings")),
    ("heights-under-limit", "check_heights", ("over_limit", "unknown_footprints", "tallest_mm")),
)

#: The most LVS issues a failure of ``lvs-matches-schematic`` lists.
ISSUE_LIMIT = 10

#: The LVS issue kinds Perfboard Studio counts as ``opens``: a net split in
#: two, and a net whose pins no copper joins.
OPEN_KINDS = ("open", "unrouted-net")

#: The ``result`` keys each check reads as a number (never a boolean), and
#: those it reads as a list.
_NUMBER_KEYS = {
    "lvs-matches-schematic": ("matched_nets", "schematic_nets"),
    "lvs-no-opens": ("opens",),
    "lvs-no-shorts": ("shorts",),
    "drc-no-errors": ("errors",),
    "erc-no-errors": ("errors",),
    "heights-under-limit": ("tallest_mm",),
}
_LIST_KEYS = {"heights-under-limit": ("over_limit", "unknown_footprints")}

#: The distribution whose installed version the ingest compares with the
#: capture's ``perfboard_studio_version``.
PERFBOARD_STUDIO_DISTRIBUTION = "perfboard-studio"

#: The top-level keys every result file the ingest reads must hold.
_RECORD_KEYS = ("document_sha256", "result")

#: What one check found: whether it passes, its failure message, its steps.
_Finding = tuple[bool, str | None, list[tuple[str, bool]] | None]


def ingest(
    document: str,
    results: str,
    *,
    height_limit_mm: float | None = None,
    netlist: str | None = None,
) -> None:
    """Report the seven checks of ``INGEST_CHECKS`` for ``document`` from the
    result files in ``results``, each through ``crucible_gate.check``. A file
    that is missing, unreadable, of another format or stale fails every check
    that reads it; one short of a key, or holding a value of the wrong type,
    fails the checks that read that key; nothing is skipped.

    With ``netlist``, a file captured from another netlist path (relative to
    the working dir, the project dir) or another circuit than ``netlist``'s,
    or from none, is stale too; and ``lvs-matches-schematic`` also reads
    ``netlist_import.json``, failing when the import did not match the
    document."""
    command = _capture_command(document, results, height_limit_mm, netlist)
    suite = Path(document).name
    try:
        data = Path(document).read_bytes()
    except OSError as error:
        _fail_all(f"cannot read the document {document}: {error}", suite)
        return
    current = hashlib.sha256(data).hexdigest()
    declared: tuple[str, str] | None = None
    netlist_components: dict = {}
    if netlist is not None:
        declared, netlist_components, unreadable = _declared_netlist(netlist)
        if unreadable is not None:
            _fail_all(unreadable, suite)
            return
    results_path = Path(results)
    if not results_path.is_dir():
        _fail_all(f"no captured results; run {command} ({results} is not a directory)", suite)
        return
    # Only `lvs-matches-schematic` reads the netlist import.
    imported = {INGEST_CHECKS[0][0]: _import_mismatch(
        results_path / f"{NETLIST_IMPORT}.json", current, command, declared)} if declared else {}
    loaded: dict[str, tuple[dict | None, str | None]] = {}
    for name, tool, keys in INGEST_CHECKS:
        if tool not in loaded:
            loaded[tool] = _load_fresh(results_path / f"{tool}.json", current, command, declared)
        record, fault = loaded[tool]
        if record is not None:
            fault = (_missing_key(f"{tool}.json", record["result"], keys)
                     or _wrong_type(f"{tool}.json", record["result"], name))
        if fault is not None or record is None:
            check(name, False, fault, suite=suite)
            continue
        ok, detail, steps = _judge(name, record, height_limit_mm, command)
        if declared is not None and name in imported:
            parts = _document_parts(data, document, netlist_components, command, imported[name])
            ok, detail, steps = _with_parts((ok, detail, steps), imported[name], parts)
        check(name, ok, None if ok else detail, suite=suite, steps=steps)


def _capture_command(
    document: str, results: str, height_limit_mm: float | None, netlist: str | None = None
) -> str:
    argv = ["-m", "crucible_gate.perfboard", "capture", document, results]
    if height_limit_mm is not None:
        argv += ["--height-limit-mm", _number(height_limit_mm)]
    if netlist is not None:
        argv += ["--netlist", netlist]
    return f"`python {shlex.join(argv)}`"


def _declared_netlist(netlist: str) -> tuple[tuple[str, str] | None, dict, str | None]:
    """``((path, digest), components, None)`` for the declared ``netlist``:
    its path relative to the working dir (the project dir), as the capture
    records it, the digest of its canonical form and that form's
    ``components``; else ``(None, {}, why)`` when it cannot be read as a KiCad
    netlist."""
    project = Path.cwd().resolve()
    relative = os.path.relpath(_within(project, netlist).resolve(), project)
    try:
        text = _within(project, netlist).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        return None, {}, f"cannot read the netlist {relative}: {error}"
    try:
        canonical = canonical_netlist(text, relative)
    except NetlistUnreadable as error:
        return None, {}, str(error)
    return (relative, netlist_digest(canonical)), canonical["components"], None


def _reimport_fix(netlist: str, command: str) -> str:
    return (f"re-import {netlist} into the document through Perfboard Studio and save it, "
            f"then re-capture with {command}")


def _load_fresh(
    path: Path, current: str, command: str, declared: tuple[str, str] | None
) -> tuple[dict | None, str | None]:
    """``_load_record``, and with a ``declared`` netlist ``(path, digest)``
    a record captured from another netlist path or circuit, or from none,
    is ``(None, why)`` too."""
    record, fault = _load_record(path, current, command)
    if record is None or declared is None:
        return record, fault
    netlist, digest = declared
    captured, captured_digest = record.get("netlist"), record.get("netlist_digest")
    if captured is None:
        return None, (f"{path.name} was captured without a netlist, but the board declares {netlist}; "
                      f"{_reimport_fix(netlist, command)}")
    if captured != netlist:
        return None, (f"{path.name} was captured from the netlist {captured}, but the board declares "
                      f"{netlist}; {_reimport_fix(netlist, command)}")
    if captured_digest != digest:
        return None, (f"{path.name} was captured from another circuit than the netlist {netlist} now "
                      f"holds (digest `{captured_digest}`, now `{digest}`); "
                      f"{_reimport_fix(netlist, command)}")
    return record, None


def _import_mismatch(path: Path, current: str, command: str, declared: tuple[str, str]) -> str | None:
    """Why the capture's netlist import at ``path`` fails
    ``lvs-matches-schematic`` (it is missing, stale, malformed, or did not
    match the document, naming the differing nets), or None when it
    matched."""
    record, fault = _load_fresh(path, current, command, declared)
    if record is None:
        return fault
    result = record["result"]
    netlist = declared[0]
    if result.get("matches") is True:
        return None
    differing = [
        f"{key}: {', '.join(str(net) for net in result.get(key) or [])}"
        for key in ("missing", "extra", "changed")
        if isinstance(result.get(key), list) and result.get(key)
    ]
    listed = "; ".join(differing) or "no net named"
    return (f"the document's nets do not match the netlist {netlist} ({listed}); "
            f"{_reimport_fix(netlist, command)}")


def _parts_fix(command: str | None) -> str:
    """How to fix a document whose parts do not match the netlist: the edit
    to make in Perfboard Studio, then the re-capture with ``command``; with
    ``command`` None -- the fault reported beside it already names that
    re-capture -- the edit alone, made before it. A re-import of the netlist
    is never offered: nothing shows it adds a part on no net or sets a
    value."""
    edit = ("in Perfboard Studio, add and place each part named missing or not placed, set "
            "each value named to the netlist's, delete the extra copies of each part held more "
            "than once, and save the document")
    if command is None:
        return f"{edit}, before that re-capture"
    return f"{edit}, then re-capture with {command}"


def _document_parts(
    data: bytes, document: str, netlist_components: dict, command: str, net_fault: str | None
) -> _Finding:
    """``_compare_components`` over the parts of the ``.perf`` document whose
    bytes are ``data`` and the declared netlist's components, its failure
    naming the edit that fixes it and the re-capture ``command`` -- unless
    ``net_fault``, the net import's fault reported in the same failure,
    already names that command: each piece of advice is stated once. A
    document whose shape cannot be read (no ``components`` list of objects
    with a string ``ref``) fails naming ``document``. Its ``formatVersion``
    is never read."""
    try:
        parsed = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        return False, f"the document {document} cannot be read for its parts: {error}", None
    components = parsed.get("components") if isinstance(parsed, dict) else None
    if not isinstance(components, list) or not all(
            isinstance(part, dict) and isinstance(part.get("ref"), str) for part in components):
        return False, (f"the document {document} cannot be read for its parts: it holds no "
                       f"`components` list of objects each with a string `ref`"), None
    ok, detail, steps = _compare_components(components, netlist_components)
    if not ok:
        named = net_fault is not None and command in net_fault
        return False, f"{detail}; {_parts_fix(None if named else command)}", None
    return ok, detail, steps


def _with_parts(judged: _Finding, imported: str | None, parts: _Finding) -> _Finding:
    """``lvs-matches-schematic``'s finding once the document's parts are
    compared: the net import's fault (else the judged failure) and the parts'
    fault in ONE failure, carrying no step; with no fault of either, the
    judged finding with a passing step for each extra part."""
    ok, detail, steps = judged
    parts_ok, parts_detail, extras = parts
    if imported is None and parts_ok:
        return ok, detail, (steps or []) + (extras or []) or None
    faults = [imported or (None if ok else detail), None if parts_ok else parts_detail]
    return False, "; ".join(fault for fault in faults if fault), None


def _fail_all(message: str, suite: str) -> None:
    for name, _tool, _keys in INGEST_CHECKS:
        check(name, False, message, suite=suite)


def _load_record(path: Path, current: str, command: str) -> tuple[dict | None, str | None]:
    """``(record, None)`` for a fresh result file at ``path``, else ``(None,
    why)``: it is missing, does not parse, states another format, lacks a key
    or was captured for another document digest than ``current``."""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None, f"{path.name} is missing from {path.parent}; run {command}"
    except (OSError, UnicodeDecodeError) as error:
        return None, f"{path.name} cannot be read: {error}"
    try:
        record = json.loads(text)
    except json.JSONDecodeError as error:
        return None, f"{path.name} does not parse: {error}"
    if not isinstance(record, dict):
        return None, f"{path.name} does not parse: it is not a JSON object"
    if record.get("format") != RESULT_FORMAT:
        return None, (f"{path.name} states format {record.get('format')!r}, not {RESULT_FORMAT!r}; "
                      f"re-capture with {command}")
    for key in _RECORD_KEYS:
        if key not in record:
            return None, f"{path.name} has no `{key}`; re-capture with {command}"
    if not isinstance(record["result"], dict):
        return None, f"{path.name}'s `result` is not an object; re-capture with {command}"
    captured = record["document_sha256"]
    if captured != current:
        return None, (f"{path.name} is stale: captured for sha256 `{captured}`, the document is "
                      f"`{current}`; re-capture with {command}")
    return record, None


def _missing_key(file_name: str, result: dict, keys: tuple[str, ...]) -> str | None:
    for key in keys:
        if key not in result:
            return f"{file_name} has no `{key}` in its result"
    return None


def _wrong_type(file_name: str, result: dict, name: str) -> str | None:
    """Each ``result`` key check ``name`` reads whose value is not a number
    or not a list, as it expects, named with the file; None when none is."""
    problems = [f"{file_name}'s `{key}` is {result[key]!r}, not a number"
                for key in _NUMBER_KEYS.get(name, ()) if not _is_number(result[key])]
    problems += [f"{file_name}'s `{key}` is {result[key]!r}, not a list"
                 for key in _LIST_KEYS.get(name, ()) if not isinstance(result[key], list)]
    return "; ".join(problems) or None


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _judge(name: str, record: dict, height_limit_mm: float | None, command: str) -> _Finding:
    result = record["result"]
    if name == "lvs-matches-schematic":
        ok, detail, steps = _lvs_matches(result)
        steps = (steps or []) + (_version_step(record, command) or [])
        return ok, detail, steps or None
    if name == "lvs-no-opens":
        return _lvs_count(result, "opens", OPEN_KINDS)
    if name == "lvs-no-shorts":
        return _lvs_count(result, "shorts", ("short",))
    if name == "lvs-no-floating-copper":
        floating = _issues(result, ("floating-conductor",))
        return (not floating, f"{len(floating)} floating conductor(s): {_issue_list(floating)}", None)
    if name == "drc-no-errors":
        return _drc(result)
    if name == "erc-no-errors":
        errors = [f for f in _objects(result["findings"]) if f.get("severity") == "error"]
        listed = "; ".join(f"{f.get('rule')}: {f.get('message')}" for f in errors)
        return (result["errors"] == 0, f"{result['errors']} ERC error(s): {listed}", None)
    return _heights(record, height_limit_mm, command)


def _objects(value: Any) -> list[dict]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _issues(result: dict, kinds: tuple[str, ...] | None = None) -> list[dict]:
    return [issue for issue in _objects(result["issues"]) if kinds is None or issue.get("kind") in kinds]


def _issue_list(issues: list[dict]) -> str:
    return "; ".join(f"{issue.get('kind')}: {issue.get('message')}" for issue in issues)


def _lvs_matches(result: dict) -> _Finding:
    issues = _issues(result)
    detail = (f"the layout does not match its schematic: {result['matched_nets']} of "
              f"{result['schematic_nets']} schematic nets matched")
    if issues:
        detail += f"; issues: {_issue_list(issues[:ISSUE_LIMIT])}"
        if len(issues) > ISSUE_LIMIT:
            detail += f"; and {len(issues) - ISSUE_LIMIT} more"
    return (result["matches_schematic"] is True, detail, None)


def _compare_components(document_components: list, netlist_components: dict) -> _Finding:
    """Compare the ``.perf`` document's ``components`` with a netlist's
    canonical ``components``: it fails when a part the netlist names is
    missing from the document, is there but not placed (no ``anchor``, or a
    null one), or holds another value -- compared as plain strings -- its
    detail naming the parts (capped at ``ISSUE_LIMIT``). A ``ref`` the
    document holds more than once fails too, named, whether or not the
    netlist names it: no copy is picked to compare. A part the netlist does
    not name never fails: each is a passing step naming it, and no step is
    reported beside a failure."""
    held: dict[str, dict] = {}
    duplicated: dict[str, None] = {}
    for part in document_components:
        if part["ref"] in held:
            duplicated[part["ref"]] = None
        held[part["ref"]] = part
    issues = [f"{ref} is in the document more than once" for ref in duplicated]
    for ref, wanted in netlist_components.items():
        if ref in duplicated:
            continue
        part = held.get(ref)
        if part is None:
            issues.append(f"{ref} is missing from the document")
        elif part.get("anchor") is None:
            issues.append(f"{ref} is in the document but not placed")
        elif part.get("value") != wanted["value"]:
            issues.append(f"{ref} has the value `{part.get('value')}` in the document and "
                          f"`{wanted['value']}` in the netlist")
    if issues:
        detail = f"the document's parts do not match the netlist: {'; '.join(issues[:ISSUE_LIMIT])}"
        if len(issues) > ISSUE_LIMIT:
            detail += f"; and {len(issues) - ISSUE_LIMIT} more"
        return False, detail, None
    steps = [(f"{ref} is on the board but not in the netlist", True)
             for ref in held if ref not in netlist_components]
    return True, None, steps or None


def _version_step(record: dict, command: str) -> list[tuple[str, bool]] | None:
    """The one passing step ``lvs-matches-schematic`` carries when the
    capture's ``perfboard_studio_version`` is null, or differs -- as a plain
    string, never ordered -- from the installed ``perfboard-studio``
    distribution's; None when they are equal or none is installed."""
    captured = record.get("perfboard_studio_version")
    if captured is None:
        return [(f"the capture recorded no Perfboard Studio version; re-capture with {command}", True)]
    try:
        installed = importlib.metadata.version(PERFBOARD_STUDIO_DISTRIBUTION)
    except importlib.metadata.PackageNotFoundError:
        return None
    if installed == captured:
        return None
    return [(f"the results were captured with Perfboard Studio {captured}, and {installed} is "
             f"installed; re-capture with {command}", True)]


def _lvs_count(result: dict, key: str, kinds: tuple[str, ...]) -> _Finding:
    detail = f"{result[key]} {key}"
    issues = _issues(result, kinds)
    if issues:
        detail += f": {_issue_list(issues)}"
    return (result[key] == 0, detail, None)


def _drc(result: dict) -> _Finding:
    violations = _objects(result["violations"])
    errors = [v for v in violations if v.get("severity") == "error"]
    listed = "; ".join(
        f"{v.get('rule')}: {v.get('message')} (holes {', '.join(str(h) for h in v.get('holes') or [])})"
        for v in errors)
    steps = [(f"{v.get('rule')}: {v.get('message')}", True)
             for v in violations if v.get("severity") == "warning"]
    return (result["errors"] == 0, f"{result['errors']} DRC error(s): {listed}", steps or None)


def _heights(record: dict, height_limit_mm: float | None, command: str) -> _Finding:
    result = record["result"]
    problems = []
    if height_limit_mm is not None:
        arguments = record.get("arguments")
        captured = arguments.get("height_limit_mm") if isinstance(arguments, dict) else None
        if captured is None:
            problems.append(f"the entry declares a height limit of {_number(height_limit_mm)} mm, but the "
                            f"results were captured with none; re-capture with {command}")
        elif captured != height_limit_mm:
            problems.append(f"the entry declares a height limit of {_number(height_limit_mm)} mm, but the "
                            f"results were captured with {_number(captured)} mm; re-capture with {command}")
    heights = {part.get("ref"): part.get("height_mm") for part in _objects(result.get("parts"))}
    for ref in result["over_limit"]:
        problems.append(f"{ref} ({_number(heights.get(ref))} mm) is over the height limit")
    for ref in result["unknown_footprints"]:
        problems.append(f"{ref} has a footprint of unknown height")
    tallest = result["tallest_mm"]
    if height_limit_mm is not None and tallest > height_limit_mm:
        problems.append(f"the tallest part ({result.get('tallest_ref')}) is {_number(tallest)} mm, above the "
                        f"declared limit of {_number(height_limit_mm)} mm")
    return (not problems, "; ".join(problems), None)


def _number(value: Any) -> str:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return f"{value:g}"
    return str(value)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m crucible_gate.perfboard",
        description="Capture a Perfboard Studio layout's check results.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    capture_parser = commands.add_parser("capture", help="write each tool's answer beside the document")
    capture_parser.add_argument("document", help="the .perf document")
    capture_parser.add_argument("results", help="the results dir the files replace")
    capture_parser.add_argument("--height-limit-mm", type=float, help="the height limit check_heights uses")
    capture_parser.add_argument("--agent", help="who captured; defaults to $CRUCIBLE_AGENT_ID")
    capture_parser.add_argument("--project-dir", help="the dir paths are relative to; defaults to the working dir")
    capture_parser.add_argument("--netlist", help="the .net file to import into the unsaved document and compare")
    ingest_parser = commands.add_parser("ingest", help="report the seven checks from the captured results")
    ingest_parser.add_argument("--document", required=True, help="the .perf document")
    ingest_parser.add_argument("--results", required=True, help="the results dir the capture wrote")
    ingest_parser.add_argument("--height-limit-mm", type=float, help="the height limit the entry declares")
    ingest_parser.add_argument("--netlist", help="the .net file the board declares its layout was imported from")
    return parser


def main(argv: list[str] | None = None) -> int:
    """Run the command line and return its exit status."""
    arguments = _parser().parse_args(argv)
    if arguments.command == "ingest":
        ingest(
            arguments.document,
            arguments.results,
            height_limit_mm=arguments.height_limit_mm,
            netlist=arguments.netlist,
        )
        return 0
    try:
        capture(
            arguments.document,
            arguments.results,
            height_limit_mm=arguments.height_limit_mm,
            agent=arguments.agent,
            project_dir=arguments.project_dir,
            netlist=arguments.netlist,
        )
    except CaptureError as error:
        print(f"capture: {error}", file=sys.stderr)
        return error.code
    return 0


if __name__ == "__main__":
    sys.exit(main())
