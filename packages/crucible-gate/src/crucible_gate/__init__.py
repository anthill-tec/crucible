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
checks still decide the exit. Standard library only.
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
    event: dict = {"event": "test-end", "name": name, "status": "pass" if ok else "fail",
                   "suite": suite or _default_suite()}
    if not ok:
        event["failure"] = {"message": detail or name}
    if steps is not None:
        event["steps"] = _steps(steps)
    _write(event)
    if ok:
        _run.passed += 1
        print(f"PASS {name}")
    else:
        _run.failed += 1
        print(f"FAIL {name}: {detail}")


def skip(name: str, reason: str) -> None:
    """Report one check the script could not make, with ``reason``."""
    _write({"event": "test-end", "name": name, "status": "pending",
            "suite": _default_suite(), "failure": {"message": reason}})
    _run.pending += 1
    print(f"SKIP {name}: {reason}")


def _chained_excepthook(previous: Any) -> Any:
    """An excepthook that notes the escaped exception, then calls ``previous``."""
    def hook(kind: type[BaseException], value: BaseException, traceback: Any) -> None:
        _run.escaped = True
        previous(kind, value, traceback)
    return hook


def _at_exit() -> None:
    """Write ``run-end`` when any call was made; exit 1 after a failed check or
    an escaped exception, else leave the script's own exit status."""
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
