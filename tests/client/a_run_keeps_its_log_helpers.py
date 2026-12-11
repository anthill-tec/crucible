"""Fixtures for the tests that read a run's `--log` file back against the
output its runner printed. Holds no `TestCase` and no test.

Nothing here says what a runner prints. Each drive puts a RECORDING SHIM
first on `PATH` under the runner's own name (`cargo`, `mvn`, `make`): it
hands the call to the real tool, passes the tool's stdout and stderr through
to the client untouched, and keeps a copy of each stream, per call, beside a
record of the call's argv. A call the tool makes of itself again beneath the
shim (cargo's own plugins) goes straight to the real tool.

The run's output is then read off what really happened:

  * the client relays its runner's output to its own console (stderr) while
    the runner works; a line of a run call that reached that console is a
    line of the run's output as the user saw it;
  * the log must hold every such line, in the order the runner printed it on
    its stream.

A line the runner printed on a stream the client does not relay (a
machine-readable stream it reads from a file, say) never reaches the console
and so is never asked of the log.
"""

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from tests.client.live_run_harness import load_toon, scrubbed_env

TOON = load_toon()

#: The environment variable naming the directory a shim keeps its calls in.
KEEP_VARIABLE = "RUN_LOG_SHIM_KEEP"
#: Set by the shim for everything beneath it: a nested call is not recorded.
_NESTED_VARIABLE = "RUN_LOG_SHIM_NESTED"
_CALLS = "calls.jsonl"

#: Ambient settings that would steer a client, its runner or its board
#: elsewhere: scrubbed from every drive.
SCRUBBED = ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_URL",
            "CRUCIBLE_BASE", "CRUCIBLE_STREAM", "CRUCIBLE_COVERAGE_PROFILE",
            "RUST_CRUCIBLE_PROJECT_DIR", "RUST_CRUCIBLE_COMPOSE_FILE",
            "MVN_CRUCIBLE_PROJECT_DIR", "MVN_CRUCIBLE_COMPOSE_FILE",
            "MVN_CRUCIBLE_MAVEN_DIR", "ARDUINO_CRUCIBLE_PROJECT_DIR",
            "CARGO_TARGET_DIR", "CARGO_BUILD_TARGET_DIR", "NEXTEST_PROFILE",
            "NEXTEST_EXPERIMENTAL_LIBTEST_JSON", "LLVM_PROFILE_FILE",
            "CARGO_LLVM_COV", "RUSTC_WRAPPER", "MAVEN_OPTS", "MAVEN_ARGS",
            "MAVEN_CONFIG", "JAVA_TOOL_OPTIONS", "TESTS", "TEST_NAME",
            "AGENT_ID", "ARDUINO_FQBN", "NATIVE_TEST_DELAY_MS",
            "NATIVE_TEST_MARK_DIR", "NATIVE_NO_LCOV", "NATIVE_JUNIT_DROP_LAST",
            _NESTED_VARIABLE, KEEP_VARIABLE)

_SHIM = r'''
import json, os, subprocess, sys, threading, time
REAL = %(real)r
argv = sys.argv[1:]
if os.environ.get(%(nested)r) or not os.environ.get(%(keep)r):
    os.execv(REAL, [REAL] + argv)
keep = os.environ[%(keep)r]
os.makedirs(keep, exist_ok=True)
seq = "%%d-%%d" %% (time.time_ns(), os.getpid())
paths = {name: os.path.join(keep, seq + "." + name) for name in ("stdout", "stderr")}
env = dict(os.environ)
env[%(nested)r] = "1"
proc = subprocess.Popen([REAL] + argv, stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE, env=env)

def pump(source, sink, path):
    with open(path, "wb") as kept:
        for line in iter(source.readline, b""):
            sink.write(line)
            sink.flush()
            kept.write(line)
            kept.flush()

pumps = [threading.Thread(target=pump, args=(proc.stdout, sys.stdout.buffer, paths["stdout"])),
         threading.Thread(target=pump, args=(proc.stderr, sys.stderr.buffer, paths["stderr"]))]
for thread in pumps:
    thread.start()
code = proc.wait()
for thread in pumps:
    thread.join()
with open(os.path.join(keep, %(calls)r), "a") as handle:
    handle.write(json.dumps({"argv": argv, "exit": code, **paths}) + "\n")
sys.exit(code)
'''


def write_runner_shim(shim_dir, tool):
    """A recording `tool` in `shim_dir` handing every call to the real
    `tool` found on PATH now; raises when there is none."""
    real = shutil.which(tool)
    if real is None:
        raise RuntimeError(f"no {tool} on PATH to record")
    os.makedirs(shim_dir, exist_ok=True)
    path = Path(shim_dir, tool)
    path.write_text(f"#!{sys.executable}\n" + _SHIM % {
        "real": real, "nested": _NESTED_VARIABLE, "keep": KEEP_VARIABLE,
        "calls": _CALLS}, encoding="utf-8")
    path.chmod(0o755)
    return path


def _lines(path):
    try:
        data = Path(path).read_bytes()
    except FileNotFoundError:
        return []
    return [line.rstrip("\r") for line in data.decode("utf-8", "replace").splitlines()]


def runner_calls(keep_dir):
    """Every call a shim recorded in `keep_dir`, in the order they ended:
    its argv, exit and the lines it printed on each stream."""
    try:
        text = Path(keep_dir, _CALLS).read_text(encoding="utf-8")
    except FileNotFoundError:
        return []
    calls = []
    for raw in text.splitlines():
        record = json.loads(raw)
        calls.append({"argv": record["argv"], "exit": record["exit"],
                      "stdout": _lines(record["stdout"]),
                      "stderr": _lines(record["stderr"])})
    return calls


def relayed_output(calls, console, is_run_call):
    """The run's output as the user saw it: for each run call (`is_run_call`
    of its argv) and each of its streams, the non-blank lines it printed that
    reached the client's `console`, in the order printed."""
    seen = set(console.splitlines())
    relayed = []
    for index, call in enumerate(calls):
        if not is_run_call(call["argv"]):
            continue
        for stream in ("stdout", "stderr"):
            lines = [line for line in call[stream] if line.strip() and line in seen]
            if lines:
                relayed.append((index, stream, lines))
    return relayed


def missing_from_log(relayed, log_text):
    """What of `relayed` the log does not hold, in its order: each missing
    line, named by its call and stream. Empty when the log holds it all."""
    log_lines = log_text.splitlines()
    missing = []
    for index, stream, lines in relayed:
        at = 0
        for line in lines:
            try:
                at = log_lines.index(line, at) + 1
            except ValueError:
                missing.append(f"call {index} {stream}: {line!r}")
    return missing


def usage_refused(result):
    """Whether argparse refused the argv before the verb ran."""
    return result.returncode == 2 and "unrecognized arguments" in (result.stderr or "")


def envelope_of(stdout, verb):
    """The LAST envelope on `stdout` naming `verb`, or None."""
    out = stdout or ""
    for match in reversed(list(re.finditer(r"(?m)^axi:", out))):
        try:
            decoded = TOON.decode(out[match.start():])
        except ValueError:
            continue
        axi = decoded.get("axi") if isinstance(decoded, dict) else None
        if isinstance(axi, dict) and axi.get("verb") == verb:
            return axi
    return None


def drive_env(path_prefix, **extra):
    """A drive's environment: `path_prefix` first on PATH, every steering
    setting scrubbed, `extra` set."""
    env = scrubbed_env(path_prefix)
    for key in SCRUBBED:
        env.pop(key, None)
    env.update({k: str(v) for k, v in extra.items()})
    return env


def drive(client, argv, *, cwd, env, keep_dir, timeout):
    """One run of `client` with `argv`, from `cwd`, its runner's calls kept
    in `keep_dir`: what it printed, the calls it made and the envelope of
    its verb."""
    os.makedirs(cwd, exist_ok=True)
    result = subprocess.run([sys.executable, str(client), *argv], cwd=cwd,
                            env={**env, KEEP_VARIABLE: str(keep_dir)},
                            capture_output=True, text=True, timeout=timeout,
                            check=False)
    return {"argv": list(argv), "result": result, "calls": runner_calls(keep_dir),
            "envelope": envelope_of(result.stdout, argv[0]), "cwd": cwd}


def transcript(run):
    result = run["result"]
    return (f"argv={run['argv']!r} exit={result.returncode} "
            f"stdout={(result.stdout or '')[-1500:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")
