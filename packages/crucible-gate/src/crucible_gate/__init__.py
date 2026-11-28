"""Report each check a gate script makes as a PASS/FAIL/SKIP line, and as one
``crucible-events`` line in the file ``CRUCIBLE_STREAM`` names.

A script calls ``check`` for each thing it verifies and ``skip`` for each it
cannot. Every call prints one line on stdout. When ``CRUCIBLE_STREAM`` names a
file, the first call opens it, writes ``run-start`` and removes the variable
from the environment, so a child process never writes into it; each call then
writes one ``test-end`` line, in the file when the call returns. At exit, when
any call was made, ``run-end`` carries the counts. A failed check, or an
exception that escapes the script, makes the script exit 1 whatever status it
would otherwise have had; otherwise its own exit status stands.

With ``CRUCIBLE_STREAM`` unset the calls only print. A stream that cannot be
opened or written is reported once on stderr; the calls go on printing and the
checks still decide the exit. A call made after the exit hook has run (from an
exit handler registered before this module was imported) still prints, but is
not streamed and does not decide the exit; that is reported once on stderr. A
name, detail, reason, suite or step name that is not a string raises
``TypeError`` before anything is written or printed. Standard library only.
"""

import atexit
import importlib.metadata
import json
import os
import sys
from collections.abc import Iterable, Sequence
from typing import Any

__all__ = ["API_VERSION", "__version__", "check", "skip"]

#: The version of this module's call surface.
API_VERSION = 1

#: The environment variable naming the stream file.
STREAM_VAR = "CRUCIBLE_STREAM"

try:
    __version__ = importlib.metadata.version("crucible-gate")
except importlib.metadata.PackageNotFoundError:
    __version__ = "0+unknown"


class _Stream:
    """The stream file, opened on the first write, written line by line.

    Opened in truncate mode and unbuffered, so each line is in the file once
    ``write`` returns. The first ``OSError`` -- opening or writing -- is said
    once on stderr, and nothing more is written."""

    def __init__(self) -> None:
        self._started = False
        self._file: Any = None
        self._path: str | None = None

    def write(self, event: dict) -> None:
        """Write one event as one ``json.dumps`` line, opening the stream first
        when this is the first write."""
        if not self._started:
            self._open()
        if self._file is None:
            return
        data = (json.dumps(event) + "\n").encode("utf-8")
        try:
            while data:
                written = self._file.write(data)
                data = data[written:]
        except OSError as exc:
            self._give_up(exc)

    def _open(self) -> None:
        """Open the file the variable names, if any, and remove the variable."""
        self._started = True
        self._path = os.environ.pop(STREAM_VAR, None)
        if not self._path:
            return
        try:
            self._file = open(self._path, "wb", buffering=0)  # noqa: SIM115 -- closed by close()
        except OSError as exc:
            self._give_up(exc)

    def _give_up(self, exc: OSError) -> None:
        """Say once on stderr that the stream stops here, and close it."""
        print(f"[crucible-gate] {STREAM_VAR}: cannot write the stream to {self._path}, "
              f"so it stops here and the checks go on: {' '.join(str(exc).split())}",
              file=sys.stderr, flush=True)
        self.close()

    def close(self) -> None:
        """Close the file, if open."""
        handle, self._file = self._file, None
        if handle is not None:
            try:
                handle.close()
            except OSError as exc:
                self._give_up(exc)


class _Run:
    """The counts the module keeps, and whether an exception escaped."""

    def __init__(self) -> None:
        self.passed = 0
        self.failed = 0
        self.pending = 0
        self.escaped = False
        self.ended = False
        self.late_reported = False

    @property
    def total(self) -> int:
        """Every check and skip made so far."""
        return self.passed + self.failed + self.pending


_stream = _Stream()
_run = _Run()


def _default_suite() -> str:
    """The running script's file name, or ``"gate"`` when it has none."""
    main = sys.modules.get("__main__")
    path = getattr(main, "__file__", None) or (sys.argv[0] if sys.argv else "")
    return os.path.basename(path) or "gate"


def _require_str(role: str, value: Any) -> None:
    """Raise ``TypeError`` when ``value``, the call's ``role``, is not a string."""
    if not isinstance(value, str):
        raise TypeError(f"crucible_gate: the {role} must be a str, not {type(value).__name__}")


def _late(line: str) -> bool:
    """When the exit hook has already run, print ``line``, say once on stderr
    that such calls are neither streamed nor counted, and return True."""
    if not _run.ended:
        return False
    print(line)
    if not _run.late_reported:
        _run.late_reported = True
        print("[crucible-gate] a check or skip was made after the exit hook ran, so it and any later "
              "one are printed only: not streamed, and they do not decide the exit",
              file=sys.stderr, flush=True)
    return True


def _write(event: dict) -> None:
    """Write ``event``, after ``run-start`` when it is the run's first."""
    if _run.total == 0:
        _stream.write({"event": "run-start"})
    _stream.write(event)


def _steps(steps: Iterable[Sequence[Any]]) -> list[dict]:
    """Each ``(name, ok[, detail])`` as a step; a failing step carries its message."""
    written = []
    for step in steps:
        name, ok = step[0], step[1]
        _require_str("step name", name)
        detail = step[2] if len(step) > 2 else None
        if ok:
            written.append({"name": name, "status": "pass"})
        else:
            written.append({"name": name, "status": "fail", "failure": {"message": detail or name}})
    return written


def check(name: str, ok: bool, detail: str | None = None, *,
          suite: str | None = None, steps: Iterable[Sequence[Any]] | None = None) -> None:
    """Report one check: ``ok`` passes it, otherwise it fails with ``detail``
    (or its name) as the message. ``suite`` defaults to the script's file name;
    ``steps`` are written with the check and never decide it."""
    _require_str("name", name)
    if detail is not None:
        _require_str("detail", detail)
    if suite is not None:
        _require_str("suite", suite)
    written_steps = _steps(steps) if steps is not None else None
    line = f"PASS {name}" if ok else f"FAIL {name}: {detail or name}"
    if _late(line):
        return
    event: dict = {"event": "test-end", "name": name, "status": "pass" if ok else "fail",
                   "suite": suite or _default_suite()}
    if not ok:
        event["failure"] = {"message": detail or name}
    if written_steps is not None:
        event["steps"] = written_steps
    _write(event)
    if ok:
        _run.passed += 1
    else:
        _run.failed += 1
    print(line)


def skip(name: str, reason: str) -> None:
    """Report one check the script could not make, with ``reason``."""
    _require_str("name", name)
    _require_str("reason", reason)
    line = f"SKIP {name}: {reason}"
    if _late(line):
        return
    _write({"event": "test-end", "name": name, "status": "pending",
            "suite": _default_suite(), "failure": {"message": reason}})
    _run.pending += 1
    print(line)


def _chained_excepthook(previous: Any) -> Any:
    """An excepthook that notes the escaped exception, then calls ``previous``."""
    def hook(kind: type[BaseException], value: BaseException, traceback: Any) -> None:
        _run.escaped = True
        previous(kind, value, traceback)
    return hook


def _at_exit() -> None:
    """Write ``run-end`` when any call was made; exit 1 after a failed check or
    an escaped exception, else leave the script's own exit status. A call made
    after this is printed only."""
    _run.ended = True
    if _run.total:
        _stream.write({"event": "run-end", "total": _run.total, "passed": _run.passed,
                       "failed": _run.failed, "pending": _run.pending})
    _stream.close()
    if _run.failed or _run.escaped:
        for handle in (sys.stdout, sys.stderr):
            if handle is not None:
                handle.flush()
        os._exit(1)


sys.excepthook = _chained_excepthook(sys.excepthook)
atexit.register(_at_exit)
