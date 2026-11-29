"""Make `led_board.perf` with the real Perfboard Studio MCP server, headless.

Usage (with any Python 3.12+; the server is the one Perfboard Studio 0.23.0
installs as a uv tool):

    python3 make_led_board.py <perfboard-studio-mcp> <out dir>

It starts the server over stdio in `<out dir>` with `QT_QPA_PLATFORM=offscreen`
and no `DISPLAY` or `WAYLAND_DISPLAY`, runs MCP's `initialize` handshake, sends
each call of `led_board.recipe.json` in order (the last one saves
`led_board.perf` into `<out dir>`), then asks `run_lvs`, `run_drc`, `run_erc`
and `check_heights` and prints every answer. Any call that errors stops it.

Not named `test_*`, so unittest discovery never collects it. The standard
library only.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

RECIPE = Path(__file__).resolve().with_name("led_board.recipe.json")


def main(server, out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    env = {name: value for name, value in os.environ.items()
           if name not in ("DISPLAY", "WAYLAND_DISPLAY")}
    env["QT_QPA_PLATFORM"] = "offscreen"
    recipe = json.loads(RECIPE.read_text(encoding="utf-8"))
    with open(out / "server-stderr.log", "w", encoding="utf-8") as stderr:
        process = subprocess.Popen([server], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=stderr, text=True, env=env, cwd=out)
        stdin, stdout = process.stdin, process.stdout
        if stdin is None or stdout is None:
            raise SystemExit("the server was started without its stdio pipes")
        next_id = 0

        def request(method, params):
            nonlocal next_id
            next_id += 1
            stdin.write(json.dumps({"jsonrpc": "2.0", "id": next_id, "method": method,
                                    "params": params}) + "\n")
            stdin.flush()
            while True:
                line = stdout.readline()
                if not line:
                    raise SystemExit(f"the server closed its stdout during {method}")
                message = json.loads(line)
                if message.get("id") == next_id:
                    return message

        def call(name, arguments):
            message = request("tools/call", {"name": name, "arguments": arguments})
            if "error" in message:
                raise SystemExit(f"{name}: {message['error']}")
            result = message["result"]
            if result.get("isError"):
                raise SystemExit(f"{name}: {result['content']}")
            return result.get("structuredContent", result)

        initialized = request("initialize", {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "led-board-fixture", "version": "1"}})
        print("serverInfo", json.dumps(initialized["result"]["serverInfo"]))
        stdin.write(json.dumps({"jsonrpc": "2.0",
                                "method": "notifications/initialized"}) + "\n")
        stdin.flush()
        for name, arguments in recipe["calls"]:
            print(name, json.dumps(call(name, arguments)))
        for name in ("run_lvs", "run_drc", "run_erc", "check_heights"):
            print(name, json.dumps(call(name, {})))
        stdin.close()
        return process.wait(timeout=60)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
