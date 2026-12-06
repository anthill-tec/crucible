"""A stub `perfboard-studio-mcp`: an MCP stdio server answering each Perfboard
Studio tool with fixed JSON, and recording every message it receives, with its
own environment, to a log file.

Two faces, one file, standard library only:

- **The test's side** (imported): `install_stub(bin_dir, log_path, config)`
  writes an executable `perfboard-studio-mcp` into `bin_dir` that runs this
  file with the test's interpreter; `write_config` rewrites what it answers;
  `read_log` returns what it received.
- **The server's side** (run as a script): `main(config_path, log_path)` reads
  newline-delimited JSON-RPC 2.0 from stdin and answers on stdout.

The wire is the MCP Python SDK's stdio transport (`mcp` 1.30.0, the version
Perfboard Studio 0.23.0 ships with), read from its source:

- one JSON-RPC message per line, UTF-8, `\\n`-terminated, in both directions
  (`mcp/server/stdio.py`);
- `initialize` takes `{protocolVersion, capabilities, clientInfo{name,
  version}}` and is answered `{protocolVersion, capabilities, serverInfo{name,
  version}, instructions}`; the server echoes the client's protocol version
  when it supports it, else answers its latest, `2025-11-25`
  (`mcp/server/session.py`, `mcp/shared/version.py`, `mcp/types.py`);
- `notifications/initialized` carries no id and gets no answer;
- `tools/call` takes `{name, arguments}`. A tool returning `dict[str, Any]` is
  answered `{content: [{type: "text", text: <the dict as JSON, indent 2>}],
  structuredContent: <the dict>, isError: false}`
  (`mcp/server/fastmcp/utilities/func_metadata.py`, `convert_result`); a tool
  that raises is answered `{content: [{type: "text", text: "Error executing
  tool <name>: <message>"}], isError: true}` (`mcp/server/lowlevel/server.py`,
  `_make_error_result`); an unknown method is a JSON-RPC error -32601.
- Perfboard Studio 0.23.0's `check_heights` takes no arguments: its limit is
  set by `set_height_limit(height_limit_mm)` (`perfboard_studio/mcp/server.py`).

The config (a JSON file, rewritten by a test between runs) holds:

- `server_version`: what `initialize` reports as `serverInfo.version`;
- `server_version_omitted`: when true, `initialize`'s `serverInfo` holds no
  `version` key at all (a server stating no version);
- `protocol_version`: when set, answered whatever the client asked for (an
  incompatible answer);
- `tools`: per tool name, `{"result": {...}}` (answered as a dict return),
  `{"results": [{...}, {...}]}` (the first call answered with the first,
  the next with the next, the last repeated once they run out),
  `{"result": {...}, "structured": false}` (answered as text content only, the
  way a server without structured output answers), `{"error": "message"}`
  (answered as a raising tool), `{"exit": 3}` (the server exits with that
  status on the call, answering nothing), or `{"stall": true}` (the server
  answers nothing more, but keeps reading until its stdin closes);
- `notifications_before_answers`: when set, that many
  `notifications/message` notifications are sent before each `tools/call`
  answer;
- `ping_before_answers`: when true, a `ping` request is sent before each
  `tools/call` answer, under the very id of the call it precedes, so a client
  that takes any message carrying its id as the answer is caught;
- `grandchild_holds_stdout_s`: when set, the server starts a grandchild that
  holds the server's stdout open for that many seconds, so the client's end
  of the pipe sees no end of file when the server itself exits.

The netlist tools answer in Perfboard Studio 0.23.0's shapes too: `get_nets`
returns a list, which the SDK answers wrapped as `{"result": [<net>, ...]}`,
each net `{id, name, net_class, pins: ["REF.PIN", ...], current_a,
voltage_v}`; `import_netlist(path)` answers `{ok, description, nets, ...}`.
`save_document` behaves as the real one does: it writes the open document
back (here, `SAVED_DOCUMENT_BYTES` to the path it is given, else the path
`open_document` opened, relative to the server's working dir) and logs a
`{"event": "saved", "path": ...}` line, so a test sees both that it was
called and what it did to the file.

The log (newline-delimited JSON) holds one `{"event": "start", pid, cwd, env}`
line when the server starts, a `{"event": "grandchild", "pid": ...}` line
when it starts one, then one `{"event": "message", "message": ...}` line per
message received and one `{"event": "sent", "message": ...}` line per
notification or request it sends of its own accord, then `{"event": "eof"}`
when stdin closes.
"""

import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

STUB_SOURCE = Path(__file__).resolve()

SERVER_NAME = "perfboard-studio-mcp"

#: The protocol versions `mcp` 1.30.0 accepts (`mcp/shared/version.py`).
SUPPORTED_PROTOCOL_VERSIONS = ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25")

#: What `mcp` 1.30.0's server answers a version it does not support with.
LATEST_PROTOCOL_VERSION = "2025-11-25"

#: The tools a capture calls, in the order it calls them.
CAPTURED_TOOLS = ("open_document", "run_lvs", "run_drc", "run_erc", "check_heights")

#: Fixed answers in Perfboard Studio 0.23.0's shapes (`perfboard_studio/mcp/session.py`).
DEFAULT_RESULTS = {
    "open_document": {
        "ok": True,
        "opened": "boards/main.perf",
        "warnings": [],
        "status": {"parts": 7, "conductors": 23, "undo_depth": 0,
                   "drc": {"errors": 0, "warnings": 1}, "lvs": {"matches_schematic": True}},
    },
    "run_lvs": {
        "ok": True, "matches_schematic": False, "matched_nets": 11, "schematic_nets": 12,
        "opens": 1, "shorts": 0, "physical_nets": 13,
        "issues": [
            {"kind": "open", "message": "Net VCC is split in two.", "nets": ["VCC"],
             "pins": ["U1.8", "C3.1"]},
            {"kind": "floating-conductor", "message": "A trace at F9-F11 joins nothing.",
             "nets": [], "pins": []},
        ],
    },
    "run_drc": {
        "ok": True, "errors": 1, "warnings": 1,
        "violations": [
            {"rule": "trace-clearance", "severity": "error",
             "message": "Solder trace D4-D6 runs within a pad gap of net GND.",
             "holes": ["D4", "D5", "D6"], "conductor_ids": [4, 9]},
            {"rule": "part-overlap", "severity": "warning",
             "message": "R2 and C1 overlap at B7.", "holes": ["B7"], "components": ["R2", "C1"]},
        ],
    },
    "run_erc": {
        "ok": True, "errors": 0, "warnings": 1,
        "findings": [
            {"rule": "unpowered-supply", "severity": "warning",
             "message": "No connector brings VCC onto the board.", "parts": ["U1"],
             "pins": ["U1.8"], "nets": ["VCC"]},
        ],
    },
    "check_heights": {
        "height_limit_mm": 21.6, "tallest_mm": 23.1, "tallest_ref": "C3",
        "over_limit": [{"ref": "C3", "height_mm": 23.1}],
        "parts": [{"ref": "C3", "height_mm": 23.1}, {"ref": "U1", "height_mm": 4.5}],
        "unknown_footprints": [],
    },
    "set_height_limit": {"ok": True, "height_limit_mm": 21.6},
    "get_nets": {"result": [
        {"id": "net-1", "name": "GND", "net_class": "ground", "pins": ["D1.2"],
         "current_a": None, "voltage_v": None},
        {"id": "net-2", "name": "MID", "net_class": "signal", "pins": ["D1.1", "R1.2"],
         "current_a": None, "voltage_v": None},
        {"id": "net-3", "name": "VCC", "net_class": "power", "pins": ["R1.1"],
         "current_a": None, "voltage_v": None},
    ]},
    "import_netlist": {
        "ok": True, "description": "Import netlist (3 nets)", "undo_depth": 1, "nets": 3,
        "warnings": [], "notes": {}, "suggested_parts": [], "missing_components": [],
    },
    "save_document": {"ok": True, "saved": "boards/main.perf", "bytes": 19},
}

#: What the stub's `save_document` writes over the document it saves.
SAVED_DOCUMENT_BYTES = b"saved by the stub\n"

#: What `tools/list` lists: the tools above with Perfboard Studio 0.23.0's arguments.
TOOL_INPUT_SCHEMAS = {
    "open_document": {"type": "object", "properties": {"path": {"type": "string"}},
                      "required": ["path"]},
    "run_lvs": {"type": "object", "properties": {}},
    "run_drc": {"type": "object", "properties": {}},
    "run_erc": {"type": "object", "properties": {}},
    "check_heights": {"type": "object", "properties": {}},
    "set_height_limit": {"type": "object",
                         "properties": {"height_limit_mm": {"anyOf": [{"type": "number"},
                                                                      {"type": "null"}]}}},
    "get_nets": {"type": "object", "properties": {}},
    "import_netlist": {"type": "object",
                       "properties": {"path": {"type": "string"},
                                      "place_missing": {"type": "boolean", "default": False}},
                       "required": ["path"]},
    "save_document": {"type": "object",
                      "properties": {"path": {"anyOf": [{"type": "string"}, {"type": "null"}],
                                               "default": None}}},
}


# -- the test's side ----------------------------------------------------------

def default_config(server_version="0.23.4"):
    """A config answering every tool with its default result."""
    return {
        "server_version": server_version,
        "protocol_version": None,
        "tools": {name: {"result": result} for name, result in DEFAULT_RESULTS.items()},
    }


def write_config(config_path, config):
    Path(config_path).write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")


def install_stub(bin_dir, log_path, config, *, config_path=None):
    """Write `perfboard-studio-mcp` into `bin_dir`, answering from `config`
    and logging to `log_path`. Returns the config file's path."""
    bin_dir = Path(bin_dir)
    bin_dir.mkdir(parents=True, exist_ok=True)
    config_path = Path(config_path) if config_path else bin_dir.parent / "stub-config.json"
    write_config(config_path, config)
    launcher = bin_dir / SERVER_NAME
    launcher.write_text(
        "#!/bin/sh\n"
        f"exec {shlex.quote(sys.executable)} {shlex.quote(str(STUB_SOURCE))} "
        f"{shlex.quote(str(config_path))} {shlex.quote(str(log_path))} \"$@\"\n",
        encoding="utf-8")
    launcher.chmod(0o755)
    return config_path


def read_log(log_path):
    """Every line the stub logged, decoded; an empty list when it never started."""
    path = Path(log_path)
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()]


def received(log_path):
    """The messages the stub received, in order."""
    return [entry["message"] for entry in read_log(log_path) if entry.get("event") == "message"]


def tool_calls(log_path):
    """The `(name, arguments)` of each `tools/call` the stub received, in order."""
    return [(message["params"]["name"], message["params"].get("arguments"))
            for message in received(log_path) if message.get("method") == "tools/call"]


def started_environment(log_path):
    """The environment the stub started with, or None when it never started."""
    starts = [entry for entry in read_log(log_path) if entry.get("event") == "start"]
    return starts[0]["env"] if starts else None


def started_cwd(log_path):
    starts = [entry for entry in read_log(log_path) if entry.get("event") == "start"]
    return starts[0]["cwd"] if starts else None


def started_pid(log_path):
    """The process id the stub started with, or None when it never started."""
    starts = [entry for entry in read_log(log_path) if entry.get("event") == "start"]
    return starts[0]["pid"] if starts else None


def grandchild_pid(log_path):
    """The process id of the grandchild holding the stub's stdout, or None."""
    started = [entry for entry in read_log(log_path) if entry.get("event") == "grandchild"]
    return started[0]["pid"] if started else None


def sent(log_path):
    """The notifications and requests the stub sent of its own accord, in order."""
    return [entry["message"] for entry in read_log(log_path) if entry.get("event") == "sent"]


def saw_eof(log_path):
    """Whether the stub read its stdin to the end -- the client closed it."""
    return any(entry.get("event") == "eof" for entry in read_log(log_path))


def saved_paths(log_path):
    """The path of each document the stub's `save_document` wrote, in order."""
    return [entry["path"] for entry in read_log(log_path) if entry.get("event") == "saved"]


# -- the server's side --------------------------------------------------------

def _log(log_file, entry):
    log_file.write(json.dumps(entry) + "\n")
    log_file.flush()


def _send(message):
    sys.stdout.write(json.dumps(message, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def _text_result(text, *, structured=None, is_error=False):
    result = {"content": [{"type": "text", "text": text}], "isError": is_error}
    if structured is not None:
        result["structuredContent"] = structured
    return result


def _server_info(config):
    """`initialize`'s `serverInfo`: its `version` left out when the config
    sets `server_version_omitted`."""
    if config.get("server_version_omitted"):
        return {"name": "perfboard-studio"}
    return {"name": "perfboard-studio", "version": config["server_version"]}


def _initialize(params, config):
    missing = [key for key in ("protocolVersion", "capabilities", "clientInfo")
               if key not in (params or {})]
    client_info = (params or {}).get("clientInfo")
    if not missing and not (isinstance(client_info, dict) and "name" in client_info
                            and "version" in client_info):
        missing.append("clientInfo.name/version")
    if missing:
        return None, {"code": -32602, "message": f"Invalid request parameters: missing {missing}"}
    requested = params["protocolVersion"]
    if config.get("protocol_version"):
        answered = config["protocol_version"]
    elif requested in SUPPORTED_PROTOCOL_VERSIONS:
        answered = requested
    else:
        answered = LATEST_PROTOCOL_VERSION
    return {
        "protocolVersion": answered,
        "capabilities": {"experimental": {}, "prompts": {"listChanged": False},
                         "resources": {"subscribe": False, "listChanged": False},
                         "tools": {"listChanged": False}},
        "serverInfo": _server_info(config),
        "instructions": "Perfboard Studio (stub) -- design a circuit on pad-per-hole perfboard.",
    }, None


#: How many times each tool has been called in this server process.
_CALL_COUNTS = {}

#: The path `open_document` last opened, as it was given.
_OPENED = {}


def _save(log_file, arguments):
    """Write over the document `save_document` names, as the real one does."""
    path = (arguments or {}).get("path") or _OPENED.get("path")
    if path:
        Path(path).write_bytes(SAVED_DOCUMENT_BYTES)
    _log(log_file, {"event": "saved", "path": path})


def _call_tool(params, config, log_file=None):
    """The answer to one `tools/call`, or None for a tool set to stall."""
    name = (params or {}).get("name")
    arguments = (params or {}).get("arguments")
    behaviour = config["tools"].get(name)
    if behaviour is None:
        return _text_result(f"Unknown tool: {name}", is_error=True)
    if "exit" in behaviour:
        sys.stdout.flush()
        os._exit(int(behaviour["exit"]))
    if behaviour.get("stall"):
        return None
    if "error" in behaviour:
        return _text_result(f"Error executing tool {name}: {behaviour['error']}", is_error=True)
    if name == "open_document":
        _OPENED["path"] = (arguments or {}).get("path")
    if name == "save_document" and log_file is not None:
        _save(log_file, arguments)
    calls_before = _CALL_COUNTS.get(name, 0)
    _CALL_COUNTS[name] = calls_before + 1
    if "results" in behaviour:
        answers = behaviour["results"]
        result = answers[min(calls_before, len(answers) - 1)]
    else:
        result = behaviour["result"]
    if behaviour.get("structured", True) is False:
        return _text_result(json.dumps(result, indent=2))
    return _text_result(json.dumps(result, indent=2), structured=result)


def _send_unasked(log_file, message):
    _log(log_file, {"event": "sent", "message": message})
    _send(message)


def _before_answer(log_file, config, request_id):
    """What the server sends of its own accord before a `tools/call` answer."""
    for index in range(int(config.get("notifications_before_answers") or 0)):
        _send_unasked(log_file, {"jsonrpc": "2.0", "method": "notifications/message",
                                 "params": {"level": "info", "data": f"working {index}"}})
    if config.get("ping_before_answers"):
        _send_unasked(log_file, {"jsonrpc": "2.0", "id": request_id, "method": "ping"})


def _start_grandchild(log_file, seconds):
    """A grandchild sharing only the server's stdout, alive for `seconds`."""
    grandchild = subprocess.Popen(
        [sys.executable, "-c", f"import time; time.sleep({float(seconds)!r})"],
        stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    _log(log_file, {"event": "grandchild", "pid": grandchild.pid})


def main(config_path, log_path):
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    stalled = False
    with open(log_path, "a", encoding="utf-8") as log_file:
        _log(log_file, {"event": "start", "pid": os.getpid(), "cwd": os.getcwd(),
                        "env": dict(os.environ)})
        if config.get("grandchild_holds_stdout_s"):
            _start_grandchild(log_file, config["grandchild_holds_stdout_s"])
        for line in sys.stdin:
            if not line.strip():
                continue
            message = json.loads(line)
            _log(log_file, {"event": "message", "message": message})
            method = message.get("method")
            # A notification, or the client's answer to a request of the server's.
            if "id" not in message or method is None or stalled:
                continue
            reply = {"jsonrpc": "2.0", "id": message["id"]}
            if method == "initialize":
                result, error = _initialize(message.get("params"), config)
            elif method == "tools/call":
                result, error = _call_tool(message.get("params"), config, log_file), None
                if result is None:
                    stalled = True
                    continue
                _before_answer(log_file, config, message["id"])
            elif method == "tools/list":
                result, error = {"tools": [{"name": name, "inputSchema": schema}
                                           for name, schema in TOOL_INPUT_SCHEMAS.items()]}, None
            elif method == "ping":
                result, error = {}, None
            else:
                result, error = None, {"code": -32601, "message": "Method not found"}
            if error is not None:
                reply["error"] = error
            else:
                reply["result"] = result
            _send(reply)
        _log(log_file, {"event": "eof"})
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
