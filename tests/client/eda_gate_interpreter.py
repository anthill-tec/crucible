"""Interpreters and installs for the tests that run an eda gate script.

Every interpreter is a scratch venv built `--without-pip` from this suite's
own interpreter, removed when the class (or test) that built it finishes, so
none but the last below can import pytest:

* `gate_python(case, wheel)` -- the `crucible-gate` wheel installed into it
  by `uv pip install`, as an operator installs it: it imports `crucible_gate`
  (its `API_VERSION` the package's, its `__version__` the wheel's);
* `no_gate_python(case)` -- a bare venv: no `crucible-gate`;
* `stub_gate_python(case)` -- a bare venv whose site-packages hold a tiny
  `crucible_gate` stating `API_VERSION = 2`;
* `perfboardless_gate_python(case)` -- a bare venv whose site-packages hold a
  tiny `crucible_gate` stating this client's `API_VERSION` (1) and shipping no
  `crucible_gate.perfboard` module, as a wheel from before the capture did;
* `format_one_perfboard_gate_python(case)` -- a bare venv whose site-packages
  hold a tiny `crucible_gate` stating this client's `API_VERSION` (1) and a
  `crucible_gate.perfboard` that reads result format
  `crucible-perfboard-result/1` only and whose ingest takes no `--netlist`,
  as a wheel from before the capture recorded a netlist; run, it prints that
  it ran to stderr and exits 1;
* `startup_printing_gate_python(case, wheel)` -- as `gate_python`, and its
  site-packages also hold a `.pth` that prints `STARTUP_LINE` on stdout each
  time the interpreter starts, as a printing `sitecustomize` does;
* `gate_and_pytest_python(case, wheel)` -- as `gate_python`, and its
  site-packages also hold a `.pth` naming this suite's own site-packages
  (after its own), so it imports this suite's pytest beside the wheel's
  `crucible_gate`: one interpreter for a project declaring both kinds of entry.

The wheel is built from the checkout's gate source by the install's own
builder (`crucible_axi.install.build_gate_wheel`) under `GATE_WHEEL_VERSION`,
a version of this module's own, so an envelope stating that version can only
have read it from the installed package. Every `uv` child runs on a cache
inside the venv's scratch dir and reads no uv configuration, so no operator
cache or setting is read or written.

`own_install(case, board_url)` lays down an eda client install of the test's
own (`<install>/clients/` beside the install's `crucible.toml`), into which a
test puts the gate wheel (`<install>/wheels/`) or a manifest
(`<install>/crucible-clients.json`) the client reads.

Not a test module: it holds no `TestCase`.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest import mock

from crucible_axi import install, manifest
from tests.client import TEST_INSTALL_MARKER, establish_test_install, pid_alive
from tests.client.client_fleet_envelope_census_helpers import declare_board
from tests.client.eda_project_harness import (
    VENV_BUILD_TIMEOUT,
    pytestless_python,
    raised_limits_table,
    scratch,
)
from tests.client.gate_wheel_contract import (
    GATE_HELPER_KEY,
    WHEELS_DIRNAME,
    gate_wheel_name,
)

#: The version the suite builds the gate wheel under: no release carries it.
GATE_WHEEL_VERSION = "9.8.7"
#: The call-surface version the gate package ships.
GATE_API_VERSION = 1
#: The call-surface version the stub states: one this client does not speak.
STUB_API_VERSION = 2
#: The install's manifest, beside its `clients/`.
MANIFEST_FILENAME = "crucible-clients.json"
#: What a startup-printing interpreter prints on stdout before anything it runs.
STARTUP_LINE = "bench rig ready: probes calibrated at startup"
#: What a probe of an interpreter's `crucible_gate` prints: its API version and
#: its version, as the client's own probe asks them.
GATE_PROBE = "import crucible_gate; print(crucible_gate.API_VERSION, crucible_gate.__version__)"

UV = shutil.which("uv")

#: The version the perfboard-less gate package states.
PERFBOARDLESS_GATE_VERSION = "1.0.0"

_PERFBOARDLESS_GATE = f'''"""A `crucible_gate` of this client's call surface that ships no `perfboard`."""

API_VERSION = {GATE_API_VERSION}
__version__ = "{PERFBOARDLESS_GATE_VERSION}"


def check(name, ok, detail=None):
    raise RuntimeError("the perfboard-less gate helper is never meant to run a check")


def skip(name, reason):
    raise RuntimeError("the perfboard-less gate helper is never meant to run a skip")
'''

#: The version the format /1 gate package states, and the result format its
#: perfboard module reads.
FORMAT_ONE_GATE_VERSION = "1.1.0"
FORMAT_ONE = "crucible-perfboard-result/1"

_FORMAT_ONE_GATE = _PERFBOARDLESS_GATE.replace(
    "that ships no `perfboard`", "whose `perfboard` reads result format /1 only").replace(
    PERFBOARDLESS_GATE_VERSION, FORMAT_ONE_GATE_VERSION)

_FORMAT_ONE_PERFBOARD = f'''"""A `crucible_gate.perfboard` from before the capture recorded a netlist:
it reads result format /1 only, and neither its capture nor its ingest takes
a `--netlist`. Run, it says it ran and exits 1."""

import argparse
import sys

RESULT_FORMAT = "{FORMAT_ONE}"


def capture(document, results, *, height_limit_mm=None, agent=None, project_dir=None):
    raise RuntimeError("the format /1 perfboard module is never meant to capture")


def ingest(document, results, *, height_limit_mm=None):
    raise RuntimeError("the format /1 perfboard module is never meant to ingest")


def _parser():
    parser = argparse.ArgumentParser(prog="python -m crucible_gate.perfboard")
    verbs = parser.add_subparsers(dest="verb", required=True)
    captured = verbs.add_parser("capture")
    captured.add_argument("document")
    captured.add_argument("results")
    captured.add_argument("--height-limit-mm", type=float)
    captured.add_argument("--agent")
    captured.add_argument("--project-dir")
    ingested = verbs.add_parser("ingest")
    ingested.add_argument("--document", required=True)
    ingested.add_argument("--results", required=True)
    ingested.add_argument("--height-limit-mm", type=float)
    return parser


def main(argv=None):
    arguments = _parser().parse_args(argv)
    print(f"{{arguments.verb}}: the format /1 perfboard module ran", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
'''

_STUB_GATE = f'''"""A stand-in `crucible_gate` stating a call surface no client speaks."""

API_VERSION = {STUB_API_VERSION}
__version__ = "{STUB_API_VERSION}.0.0"


def check(name, ok, detail=None):
    raise RuntimeError("the stub gate helper is never meant to run a check")


def skip(name, reason):
    raise RuntimeError("the stub gate helper is never meant to run a skip")
'''


def build_gate_wheel(directory, version=GATE_WHEEL_VERSION):
    """Write the gate wheel for `version`, as the install builds it, into
    `directory`; answers its path."""
    path = Path(directory, gate_wheel_name(version))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(install.build_gate_wheel(manifest.source_gate_dir(), version))
    return str(path)


def _run(argv, cwd, env=None):
    return subprocess.run(argv, cwd=cwd, env=env, capture_output=True, text=True,
                          timeout=VENV_BUILD_TIMEOUT, check=False)


def _bare_venv(case, prefix):
    """`(python, root)`: a venv built `--without-pip` in a scratch root."""
    root = scratch(case, prefix)
    venv_dir = os.path.join(root, "venv")
    built = _run([sys.executable, "-m", "venv", "--without-pip", venv_dir], cwd=root)
    if built.returncode != 0:
        raise RuntimeError(f"could not build the venv {venv_dir}: {built.stderr[-1500:]!r}")
    return os.path.join(venv_dir, "bin", "python"), root


def _imports(python, module, cwd):
    return _run([python, "-c", f"import {module}"], cwd=cwd).returncode == 0


def _probed(python, cwd):
    """What the interpreter's `crucible_gate` states, as `GATE_PROBE` prints it."""
    probe = _run([python, "-c", GATE_PROBE], cwd=cwd)
    if probe.returncode != 0:
        raise RuntimeError(f"{python} cannot import crucible_gate: {probe.stderr[-1500:]!r}")
    return probe.stdout.strip()


def _install_gate_wheel(python, root, wheel):
    """Install the gate `wheel` into `python`'s venv by `uv pip install`, and
    check that its `crucible_gate` states the package's API version and the
    wheel's version."""
    if UV is None:
        raise RuntimeError("uv is not on PATH: the gate wheel is installed through it")
    env = dict(os.environ)
    for name in ("VIRTUAL_ENV", "PYTHONPATH", "UV_CONFIG_FILE"):
        env.pop(name, None)
    env["UV_CACHE_DIR"] = os.path.join(root, "uv-cache")
    env["UV_NO_CONFIG"] = "1"
    installed = _run([UV, "pip", "install", "--offline", "--no-deps", "--python", python, wheel],
                     cwd=root, env=env)
    if installed.returncode != 0:
        raise RuntimeError(f"uv could not install {wheel} into {python}: "
                           f"{installed.stderr[-1500:]!r}")
    stated = _probed(python, root)
    expected = f"{GATE_API_VERSION} {Path(wheel).name.split('-')[1]}"
    if stated != expected:
        raise RuntimeError(f"fixture broken: {python}'s crucible_gate states {stated!r}, "
                           f"not {expected!r}")


def _purelib(python, cwd):
    """`python`'s own site-packages."""
    purelib = _run([python, "-c", "import sysconfig; print(sysconfig.get_path('purelib'))"],
                   cwd=cwd)
    if purelib.returncode != 0:
        raise RuntimeError(f"{python} names no site-packages: {purelib.stderr[-1500:]!r}")
    return Path(purelib.stdout.strip())


def gate_python(case, wheel):
    """A pytest-less venv with the gate `wheel` installed by `uv pip install`."""
    python, root = _bare_venv(case, "eda-gate-venv-")
    _install_gate_wheel(python, root, wheel)
    if _imports(python, "pytest", root):
        raise RuntimeError(f"fixture broken: {python} imports pytest")
    return python


def gate_and_pytest_python(case, wheel):
    """A venv with the gate `wheel` installed by `uv pip install` that also
    imports this suite's own pytest: a `.pth` in its site-packages names this
    suite's site-packages, which `site` appends after the venv's own, so its
    `crucible_gate` is still the wheel's."""
    python, root = _bare_venv(case, "eda-gate-pytest-venv-")
    _install_gate_wheel(python, root, wheel)
    suite_purelib = _purelib(sys.executable, root)
    _purelib(python, root).joinpath("suite-pytest.pth").write_text(
        f"{suite_purelib}\n", encoding="utf-8")
    if not _imports(python, "pytest", root):
        raise RuntimeError(f"fixture broken: {python} cannot import pytest "
                           f"through {suite_purelib}")
    stated = _probed(python, root)
    expected = f"{GATE_API_VERSION} {Path(wheel).name.split('-')[1]}"
    if stated != expected:
        raise RuntimeError(f"fixture broken: beside pytest, {python}'s crucible_gate "
                           f"states {stated!r}, not {expected!r}")
    return python


def startup_printing_gate_python(case, wheel):
    """A pytest-less venv with the gate `wheel` installed by `uv pip install`,
    whose site-packages hold a `.pth` printing `STARTUP_LINE` on stdout at
    every start, before the code it was asked to run."""
    python, root = _bare_venv(case, "eda-gate-startup-venv-")
    _install_gate_wheel(python, root, wheel)
    _purelib(python, root).joinpath("startup-banner.pth").write_text(
        f"import sys; print({STARTUP_LINE!r}, flush=True)\n", encoding="utf-8")
    probe = _run([python, "-c", GATE_PROBE], cwd=root)
    lines = probe.stdout.splitlines()
    answer = f"{GATE_API_VERSION} {Path(wheel).name.split('-')[1]}"
    # `site` may read the one site-packages under two names (`lib` and its
    # `lib64` link), so the line may be printed more than once.
    if (probe.returncode != 0 or len(lines) < 2 or lines[-1] != answer
            or set(lines[:-1]) != {STARTUP_LINE}):
        raise RuntimeError(f"fixture broken: {python} answers the probe with "
                           f"{probe.stdout!r} (exit {probe.returncode}), not "
                           f"{STARTUP_LINE!r} line(s) then {answer!r}")
    return python

def no_gate_python(case):
    """A bare venv: it imports neither `crucible_gate` nor pytest."""
    python = pytestless_python(case)
    if _imports(python, "crucible_gate", os.path.dirname(python)):
        raise RuntimeError(f"fixture broken: {python} imports crucible_gate")
    return python


def stub_gate_python(case):
    """A bare venv whose site-packages hold a stub `crucible_gate` stating
    `API_VERSION = 2`."""
    python, root = _bare_venv(case, "eda-stub-gate-venv-")
    purelib = _run([python, "-c", "import sysconfig; print(sysconfig.get_path('purelib'))"],
                   cwd=root)
    if purelib.returncode != 0:
        raise RuntimeError(f"{python} names no site-packages: {purelib.stderr[-1500:]!r}")
    package = Path(purelib.stdout.strip(), "crucible_gate")
    package.mkdir(parents=True, exist_ok=True)
    package.joinpath("__init__.py").write_text(_STUB_GATE, encoding="utf-8")
    stated = _probed(python, root)
    if stated != f"{STUB_API_VERSION} {STUB_API_VERSION}.0.0":
        raise RuntimeError(f"fixture broken: the stub states {stated!r}")
    return python


def perfboardless_gate_python(case):
    """A bare venv whose site-packages hold a `crucible_gate` stating
    `API_VERSION = 1` (the call surface this client speaks) and no
    `crucible_gate.perfboard` module."""
    python, root = _bare_venv(case, "eda-perfboardless-gate-venv-")
    package = _purelib(python, root).joinpath("crucible_gate")
    package.mkdir(parents=True, exist_ok=True)
    package.joinpath("__init__.py").write_text(_PERFBOARDLESS_GATE, encoding="utf-8")
    stated = _probed(python, root)
    if stated != f"{GATE_API_VERSION} {PERFBOARDLESS_GATE_VERSION}":
        raise RuntimeError(f"fixture broken: the perfboard-less gate states {stated!r}")
    if _imports(python, "crucible_gate.perfboard", root):
        raise RuntimeError(f"fixture broken: {python} imports crucible_gate.perfboard")
    return python


def format_one_perfboard_gate_python(case):
    """A bare venv whose site-packages hold a `crucible_gate` stating
    `API_VERSION = 1` (the call surface this client speaks) and a
    `crucible_gate.perfboard` reading result format /1 only."""
    python, root = _bare_venv(case, "eda-format-one-gate-venv-")
    package = _purelib(python, root).joinpath("crucible_gate")
    package.mkdir(parents=True, exist_ok=True)
    package.joinpath("__init__.py").write_text(_FORMAT_ONE_GATE, encoding="utf-8")
    package.joinpath("perfboard.py").write_text(_FORMAT_ONE_PERFBOARD, encoding="utf-8")
    stated = _probed(python, root)
    if stated != f"{GATE_API_VERSION} {FORMAT_ONE_GATE_VERSION}":
        raise RuntimeError(f"fixture broken: the format /1 gate states {stated!r}")
    read = _run([python, "-c", "import crucible_gate.perfboard as p; print(p.RESULT_FORMAT)"],
                cwd=root)
    if read.returncode != 0 or read.stdout.strip() != FORMAT_ONE:
        raise RuntimeError(f"fixture broken: {python}'s crucible_gate.perfboard reads "
                           f"{read.stdout.strip()!r} ({read.stderr[-500:]!r}), not {FORMAT_ONE!r}")
    return python


def own_install(case, board_url):
    """An eda client install of `case`'s own, in a parent it owns, its
    `crucible.toml` declaring `board_url`; answers the install dir."""
    parent = scratch(case, "eda-gate-install-parent-")
    cleanup = case.addClassCleanup if isinstance(case, type) else case.addCleanup
    environ = {}
    with mock.patch.object(tempfile, "tempdir", parent):
        laid_down = Path(establish_test_install(
            environ, pid=os.getpid(), pid_alive=pid_alive, at_exit=cleanup))
    if environ != {TEST_INSTALL_MARKER: str(laid_down)}:
        raise RuntimeError(f"the install was not laid down fresh: {environ!r}")
    config = declare_board(laid_down / "crucible.toml", board_url)
    with open(config, "a", encoding="utf-8") as handle:
        handle.write(raised_limits_table())
    return laid_down


def install_wheel_dir(install_dir):
    """Where the install keeps its gate wheel."""
    return Path(install_dir, WHEELS_DIRNAME)


def write_manifest(install_dir, wheel_path, version=GATE_WHEEL_VERSION):
    """Write the install's manifest listing the gate wheel at `wheel_path`."""
    path = Path(install_dir, MANIFEST_FILENAME)
    path.write_text(json.dumps({GATE_HELPER_KEY: {"path": str(wheel_path), "version": version}},
                               indent=2) + "\n", encoding="utf-8")
    return path
