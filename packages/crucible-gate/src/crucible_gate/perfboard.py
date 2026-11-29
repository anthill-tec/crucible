"""Capture a Perfboard Studio layout's check results into committed files.

``python -m crucible_gate.perfboard capture <document> <results dir>
[--height-limit-mm N] [--agent ID] [--project-dir DIR]`` starts the Perfboard
Studio MCP server (``perfboard-studio-mcp``) headless over stdio, opens the
document, asks it for ``run_lvs``, ``run_drc``, ``run_erc`` and
``check_heights``, and writes each tool's answer, verbatim, as
``<results dir>/<tool>.json``.

Each file is a JSON object with sorted keys and a trailing newline: ``format``,
``tool``, ``arguments``, ``perfboard_studio_version``, ``document`` (relative to
the project dir), ``document_sha256``, ``captured_at`` (ISO-8601 UTC),
``captured_by`` and ``result``. The five files are written to a temporary
directory that then replaces the results dir, so a failed capture leaves an
earlier results dir as it was.

Exit status: 0 on success; 2 for a document that cannot be read or an unknown
sub-command; 3 when ``open_document`` does not answer ``ok: true``; 5 when the
server cannot be found or started, answers an incompatible protocol version,
reports a tool error, or exits or stops answering mid-call. The server is shut
down in every case. Standard library only.
"""

import argparse
import contextlib
import datetime
import hashlib
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from types import TracebackType
from typing import IO, Any

from crucible_gate import __version__

__all__ = ["CaptureError", "McpStdioClient", "capture", "main"]

#: The ``format`` every result file states.
RESULT_FORMAT = "crucible-perfboard-result/1"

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


class McpStdioClient:
    """An MCP client over a child process's stdin and stdout, one JSON-RPC
    message per line.

    A background thread reads the child's stdout into a queue, so every answer
    is awaited for at most ``timeout`` seconds. A child that exits, closes its
    stdout or does not answer in time ends the call with a ``CaptureError``
    (exit 5) naming the call."""

    def __init__(self, argv: list[str], env: dict[str, str], timeout: float = CALL_TIMEOUT_S) -> None:
        try:
            self._process = subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                env=env,
                text=True,
                encoding="utf-8",
            )
        except OSError as error:
            raise CaptureError(EXIT_SERVER, f"cannot start {argv[0]}: {error}") from error
        # Both are pipes, so neither is None.
        self._stdin: IO[str] = self._process.stdin  # type: ignore[assignment]
        self._stdout: IO[str] = self._process.stdout  # type: ignore[assignment]
        self._timeout = timeout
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
        """Send one request and return its ``result``, skipping any message
        that does not carry this request's id."""
        self._next_id += 1
        request_id = self._next_id
        self._send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}, label)
        while True:
            message = self._receive(label)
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
        does not exit in time."""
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
        self._stdout.close()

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
) -> Path:
    """Capture every tool's answer for ``document`` into ``results`` and
    return the results dir. Prints one line per tool, then the results dir."""
    project = Path(project_dir) if project_dir else Path.cwd()
    project = project.resolve()
    document_path = _within(project, document)
    results_path = _within(project, results)

    try:
        digest = hashlib.sha256(document_path.read_bytes()).hexdigest()
    except OSError as error:
        raise CaptureError(EXIT_DOCUMENT, f"cannot read the document {document}: {error}") from error

    answers = _ask_server(document_path, height_limit_mm)

    captured_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    captured_by = agent or os.environ.get("CRUCIBLE_AGENT_ID") or None
    common = {
        "format": RESULT_FORMAT,
        "perfboard_studio_version": answers.version,
        "document": os.path.relpath(document_path, project),
        "document_sha256": digest,
        "captured_at": captured_at,
        "captured_by": captured_by,
    }
    records = {
        tool: {**common, "tool": tool, "arguments": arguments, "result": result}
        for tool, (arguments, result) in answers.tools.items()
    }
    _replace_results(results_path, records)
    for tool in records:
        print(f"{tool}: captured")
    print(results_path)
    return results_path


class _Answers:
    """The server's version and each tool's arguments and answer."""

    def __init__(self, version: str | None) -> None:
        self.version = version
        self.tools: dict[str, tuple[dict, Any]] = {}


def _ask_server(document: Path, height_limit_mm: float | None) -> _Answers:
    with McpStdioClient([_find_server()], _headless_env()) as client:
        server_info = client.initialize().get("serverInfo") or {}
        answers = _Answers(server_info.get("version"))

        open_arguments = {"path": str(document)}
        opened = client.call_tool("open_document", open_arguments)
        if not isinstance(opened, dict) or opened.get("ok") is not True:
            message = opened.get("message") if isinstance(opened, dict) else opened
            raise CaptureError(EXIT_NOT_OPENED, f"open_document: {message}")
        if answers.version is None:
            answers.version = opened.get("version")
        answers.tools["open_document"] = (open_arguments, opened)

        for tool in CHECK_TOOLS:
            answers.tools[tool] = ({}, client.call_tool(tool, {}))

        height_arguments: dict = {}
        if height_limit_mm is not None:
            height_arguments = {"height_limit_mm": height_limit_mm}
            client.call_tool("set_height_limit", height_arguments)
        answers.tools["check_heights"] = (height_arguments, client.call_tool("check_heights", {}))
    return answers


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
    results.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(dir=results.parent, prefix=f".{results.name}.capture-"))
    try:
        for tool, record in records.items():
            text = json.dumps(record, sort_keys=True, indent=2, ensure_ascii=False) + "\n"
            (staging / f"{tool}.json").write_text(text, encoding="utf-8")
        if results.exists():
            shutil.rmtree(results)
        staging.rename(results)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise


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
    return parser


def main(argv: list[str] | None = None) -> int:
    """Run the command line and return its exit status."""
    arguments = _parser().parse_args(argv)
    try:
        capture(
            arguments.document,
            arguments.results,
            height_limit_mm=arguments.height_limit_mm,
            agent=arguments.agent,
            project_dir=arguments.project_dir,
        )
    except CaptureError as error:
        print(f"capture: {error}", file=sys.stderr)
        return error.code
    return 0


if __name__ == "__main__":
    sys.exit(main())
