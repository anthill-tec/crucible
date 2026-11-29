"""CR-CRU-046 C3 -- the §S3 ENVIRONMENT GATE (docs/changes/
CR-CRU-046-toon-conformance.md §S3 / AC "on an environment where only
`crucible-axi` + uv are installed, `uv run <client>.py` (the documented
way) succeeds").

`build_manifest` (crucible_axi/manifest.py) records each client as a bare
FILE PATH, and every documented invocation is now `uv run <client>.py`
(PEP 723 inline script metadata + uv, landed in C1/C2). §S3's risk
section is explicit that this AC is deliberately an ENVIRONMENT test,
not a unit test -- the failure
mode it guards (`ModuleNotFoundError: toon` on any machine that only has
`crucible-axi` + uv, without the repo checkout's ambient tooling) is
invisible to every in-repo import-by-path test, because those tests run
with the repo's own interpreter and cwd on `sys.path`.

This suite builds the real wheel, installs it into a SCRATCH uv venv (so
the on-disk client copies are the ACTUAL installed artifact, not an
unzipped wheel member), locates the installed `crucible_axi` package's own
`clients/` directory (mirroring `manifest.source_clients_dir()`'s
"installed package data" candidate and `manifest.py`'s
`<dir>/{stack}-crucible.py` naming), then drives `uv run <installed
path> --help` through a SANITIZED environment (no `PYTHONPATH`, no
`VIRTUAL_ENV`) from a cwd OUTSIDE the repo (and outside the scratch venv's
own directory, which would otherwise present a project root uv might try
to sync instead of resolving the script's own PEP 723 block).

Three guarantees, in order:

    1. THE GATE ITSELF -- `uv run <installed bun-crucible.py> --help` and
       `uv run <installed python-crucible.py> --help` both exit 0 with
       non-empty help output, proving the mechanism is not bun-specific.
    2. PEP 723 SURVIVAL -- the wheel/install pipeline must not strip the
       `# /// script` block off any of the seven installed clients; each
       still declares `requires-python = ">=3.14"` and an EMPTY
       `dependencies = []` (the §S2/§S3 stub-landmine guard).
    3. NEGATIVE CONTROL -- a copy of an installed client with its PEP 723
       `dependencies` corrupted to name a package that cannot exist MUST
       make `uv run` fail with a resolver error naming that package. This
       is what proves guarantees 1-2 actually exercise uv's metadata
       resolution rather than passing no matter what a script declares.

HONESTY NOTE (per the C3 dispatch): guarantees 1 and 2 may well be BORN
GREEN -- the PEP 723 + `uv run` mechanism landed in C1, and reality may
already conform. That is a legitimate, expected outcome for an
environment-gate cycle; this file does not manufacture failure to force a
RED signal on them. The negative control (guarantee 3) is what demonstrates
the harness has bite regardless of the born-state of 1-2.

Cost: ONE wheel build (`python -m build --wheel`, ~1s warm) + ONE `uv venv`
+ ONE `uv pip install` of that wheel, shared by the whole class via
`setUpClass` (same posture as `test_crucible_axi_wheel_packaging.py`) --
each of the four test methods below then costs only its own `uv run`
subprocess (each performs its own fresh dependency resolution, since `uv
run` on a standalone script does not reuse the scratch venv's
site-packages).

Invocation:
    python3 -m pytest tests/client/integration/test_cr046_uv_env_gate.py -q
Fallback:
    .venv/bin/python -m unittest tests.client.integration.test_cr046_uv_env_gate
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path

from tests.client import perfboard_studio_mcp_stub as perfboard_stub
from tests.client.wheel_build_modules import build_modules_gap
from tests.client.cr046_uv_env_gate_helpers import REPO_ROOT, _sanitized_env, _uv_env
from tests.client.gate_wheel_contract import (
    GATE_HELPER_KEY,
    GATE_SOURCE_FILES,
    gate_wheel_name,
    gate_wheel_path,
    gate_wheels_in,
    metadata_problems,
    record_problems,
)

UV_BINARY = shutil.which("uv")

# The seven client stacks that ship a `*-crucible.py` client, matching
# `crucible_axi/manifest.py`'s `CLIENT_STACKS` tuple exactly.
CLIENT_STACKS = ("bun", "python", "rust", "mvn", "arduino", "go", "eda")

# Drives the INSTALLED package's own `[fleet]` and `[manifest]` stage runners
# against a scratch target given as argv[1]. Only those two stages run: the
# `[server]` and `[unit]` stages provision globally and are never driven here.
_INSTALLED_FLEET_AND_MANIFEST_PROBE = """\
import sys
from crucible_axi import install, manifest

target = sys.argv[1]
install.run_fleet_stage(target)
manifest.run_manifest_stage(target)
"""

# Drives the fleet stage of a COPY of the installed `crucible_axi` package,
# found on PYTHONPATH under the root given as argv[2], against the scratch
# target given as argv[1]. Exits 97 when `crucible_axi` resolved anywhere but
# the copy, so a run that never reached the copy cannot pass for one that did.
_COPIED_PACKAGE_FLEET_PROBE = """\
import os
import sys

target, root = sys.argv[1], sys.argv[2]
import crucible_axi
here = os.path.dirname(os.path.dirname(os.path.abspath(crucible_axi.__file__)))
if here != os.path.abspath(root):
    print(f"probe: crucible_axi was imported from {crucible_axi.__file__}, "
          f"not the copy under {root}", file=sys.stderr)
    sys.exit(97)
from crucible_axi import install
install.run_fleet_stage(target)
"""
WRONG_PACKAGE_EXIT = 97

# A gate script: two checks, one failing, and a skip, with a child process
# started after the first check reporting whether it inherited the stream.
# Its interpreter and the module it imported go to stderr.
GATE_SCRIPT = """\
import subprocess
import sys

import crucible_gate
from crucible_gate import check, skip

print(f"interpreter {sys.version_info[0]}.{sys.version_info[1]}", file=sys.stderr)
print(f"module {crucible_gate.__file__}", file=sys.stderr)
check("rowA", True)
child = subprocess.run(
    [sys.executable, "-c",
     "import os; print(os.environ.get('CRUCIBLE_STREAM', 'unset'))"],
    capture_output=True, text=True)
print("child CRUCIBLE_STREAM=" + child.stdout.strip())
check("rowB", False, "U4 B3 unconnected")
skip("bench", "not populated")
"""
GATE_SCRIPT_STDOUT = [
    "PASS rowA",
    "child CRUCIBLE_STREAM=unset",
    "FAIL rowB: U4 B3 unconnected",
    "SKIP bench: not populated",
]
GATE_SCRIPT_CHECKS = [
    ("rowA", "pass", None),
    ("rowB", "fail", "U4 B3 unconnected"),
    ("bench", "pending", "not populated"),
]

# The interpreter the gate package's floor names, found the way the suite
# finds its other tools: through uv, never downloaded.
GATE_FLOOR_PYTHON = "3.12"

# The Perfboard Studio capture the gate wheel ships, run against the stub
# `perfboard-studio-mcp`: a document of fixed bytes in a scratch project, its
# results dir beside it, and the stub's `serverInfo.version` (no release's).
PERFBOARD_CAPTURE_MODULE = "crucible_gate.perfboard"
PERFBOARD_DOCUMENT = "boards/main.perf"
PERFBOARD_RESULTS = "boards/main.perfboard-results"
PERFBOARD_DOCUMENT_BYTES = b'{"format": "perfboard-studio/3", "parts": []}\n'
PERFBOARD_STUB_VERSION = "0.23.4"
PERFBOARD_AGENT = "bare-312-capturer"

# A source mtime no build machine produces incidentally (2001-09-09).
SOURCE_MTIME_NS = 1_000_000_000 * 1_000_000_000

BUILD_TIMEOUT_SECONDS = 600
UV_TIMEOUT_SECONDS = 120
VENV_TIMEOUT_SECONDS = 300
CORRUPT_DEPENDENCY = "definitely-not-a-real-package-xyzzy>=99"

# The PEP 723 block regex/unpacking, so this file asserts the block's shape
# against the INSTALLED copies rather than the source checkout.
PEP723_BLOCK_RE = re.compile(
    r"(?m)^# /// script\s*$\n((?:^#(?:| .*)$\n)*)^# ///\s*$", re.MULTILINE
)


def _parse_pep723_block(text):
    """Return the parsed PEP 723 TOML body, or None if no block is found."""
    match = PEP723_BLOCK_RE.search(text)
    if match is None:
        return None
    toml_lines = []
    for line in match.group(1).splitlines():
        if line == "#":
            toml_lines.append("")
        elif line.startswith("# "):
            toml_lines.append(line[2:])
        else:
            return None
    return tomllib.loads("\n".join(toml_lines))


class Cr046UvEnvironmentGateTest(unittest.TestCase):
    """§S3 gate (CR-CRU-046 C3). See module docstring for the full
    contract. No skip-guard: `setUpClass` raises (fail-fast) rather than
    skips when `uv` or a `build`-capable interpreter is absent -- a silent
    skip is exactly how an environment defect this suite exists to catch
    would stay invisible."""

    tmp_root = None
    wheel_path = None
    build_result = None
    venv_python = None
    venv_result = None
    install_result = None
    installed_clients_dir = None

    @classmethod
    def setUpClass(cls):
        if UV_BINARY is None:
            # Fail LOUDLY, not a skip: the whole point of this suite is to
            # prove the documented `uv run` invocation works. A silent skip
            # would hide the exact defect class §S3 exists to catch.
            raise RuntimeError(
                "`uv` is not on PATH; the §S3 environment gate cannot be "
                "verified without it (uv is a hard prerequisite of the "
                "install chain per CR-CRU-046 §S3). Remedy: install uv.")

        gap = build_modules_gap()
        if gap is not None:
            raise RuntimeError(f"the §S3 gate needs a real wheel to install: {gap}")

        cls.tmp_root = tempfile.mkdtemp(prefix="cr046-uv-env-gate-")
        dist_dir = os.path.join(cls.tmp_root, "dist")
        cls.build_result = subprocess.run(
            [sys.executable, "-m", "build", "--wheel", "--no-isolation",
             "--outdir", dist_dir],
            cwd=str(REPO_ROOT), capture_output=True, text=True,
            timeout=BUILD_TIMEOUT_SECONDS)

        wheels = (sorted(Path(dist_dir).glob("*.whl"))
                   if os.path.isdir(dist_dir) else [])
        cls.wheel_path = wheels[0] if wheels else None
        if cls.wheel_path is None:
            return  # test methods report the precise diagnostic

        venv_dir = os.path.join(cls.tmp_root, "scratch-venv")
        cls.venv_result = subprocess.run(
            [UV_BINARY, "venv", venv_dir], env=_uv_env(), capture_output=True,
            text=True, timeout=UV_TIMEOUT_SECONDS)
        cls.venv_python = os.path.join(venv_dir, "bin", "python")
        if cls.venv_result.returncode != 0:
            return

        cls.install_result = subprocess.run(
            [UV_BINARY, "pip", "install", "--python", cls.venv_python,
             str(cls.wheel_path)],
            env=_uv_env(), capture_output=True, text=True, timeout=UV_TIMEOUT_SECONDS)
        if cls.install_result.returncode == 0:
            cls.installed_clients_dir = cls._resolve_installed_clients_dir()

    @classmethod
    def _resolve_installed_clients_dir(cls):
        """Ask the SCRATCH venv's own interpreter where it laid down the
        installed `crucible_axi` package, mirroring
        `manifest.source_clients_dir()`'s "installed package data" candidate
        (`<package-dir>/clients`) and `manifest.py`'s
        `{stack}-crucible.py` naming. Run from `cls.tmp_root` (NOT the
        repo) so `-c`'s implicit cwd-on-sys.path cannot shadow the
        installed package with the source-checkout `crucible_axi/`
        directory sitting at the repo root -- that shadowing is a real
        failure mode this helper hit during development."""
        probe = subprocess.run(
            [cls.venv_python, "-c",
             "import crucible_axi, os; "
             "print(os.path.dirname(crucible_axi.__file__))"],
            cwd=cls.tmp_root, capture_output=True, text=True,
            timeout=UV_TIMEOUT_SECONDS)
        if probe.returncode != 0:
            return None
        return os.path.join(probe.stdout.strip(), "clients")

    @classmethod
    def tearDownClass(cls):
        if cls.tmp_root:
            shutil.rmtree(cls.tmp_root, ignore_errors=True)

    def _require_installed_clients_dir(self):
        self.assertIsNotNone(
            self.wheel_path,
            f"no wheel was produced; build stderr:\n"
            f"{self.build_result.stderr if self.build_result else '(none)'}")
        self.assertIsNotNone(
            self.venv_result, "uv venv was never attempted")
        self.assertEqual(
            self.venv_result.returncode, 0,
            f"`uv venv` failed to create the scratch venv; stderr:\n"
            f"{self.venv_result.stderr}")
        self.assertIsNotNone(
            self.install_result, "install was never attempted")
        self.assertEqual(
            self.install_result.returncode, 0,
            f"`uv pip install` of the built wheel into the scratch venv "
            f"failed; stderr:\n{self.install_result.stderr}")
        self.assertIsNotNone(
            self.installed_clients_dir,
            "could not resolve the installed crucible_axi package's "
            "clients directory")
        return self.installed_clients_dir

    def _fresh_run_dir(self):
        """A fresh, empty directory OUTSIDE the repo (and outside the
        scratch venv) to `uv run` from. cwd matters here: `uv run
        <script>.py` treats the cwd as a potential project root, and the
        repo root carries its OWN `pyproject.toml`, which would make uv try
        to sync the repo's project environment instead of resolving the
        script's inline PEP 723 metadata. A directory with no
        `pyproject.toml` anywhere above it forces the PEP-723-script code
        path -- the one the §S3 AC actually documents."""
        run_dir = tempfile.mkdtemp(prefix="cr046-uv-run-", dir=self.tmp_root)
        self.addCleanup(shutil.rmtree, run_dir, ignore_errors=True)
        return run_dir

    def _uv_run_help(self, client_path):
        return subprocess.run(
            [UV_BINARY, "run", client_path, "--help"],
            cwd=self._fresh_run_dir(), env=_sanitized_env(),
            capture_output=True, text=True, timeout=UV_TIMEOUT_SECONDS)

    # -- 1. THE GATE ITSELF ----------------------------------------------

    def test_uv_run_installed_bun_client_help_succeeds(self):
        """The §S3 AC, literally: `uv run <installed bun-crucible.py>
        --help` under a sanitized environment (no PYTHONPATH/VIRTUAL_ENV,
        cwd outside the repo) must exit 0 with non-empty help output."""
        clients_dir = self._require_installed_clients_dir()
        client_path = os.path.join(clients_dir, "bun-crucible.py")
        self.assertTrue(os.path.isfile(client_path),
                         f"installed client missing: {client_path}")
        result = self._uv_run_help(client_path)
        self.assertEqual(
            result.returncode, 0,
            f"`uv run {client_path} --help` failed under a sanitized env "
            f"(only crucible-axi + uv installed); stderr:\n{result.stderr}")
        self.assertTrue(
            result.stdout.strip(),
            "`uv run bun-crucible.py --help` produced empty stdout")
        self.assertIn("bun-crucible", result.stdout,
                      f"expected the client's own usage banner in stdout, "
                      f"got:\n{result.stdout}")

    def test_uv_run_installed_python_client_help_succeeds(self):
        """Repeats the gate on a SECOND, unrelated client to prove the
        mechanism is not bun-specific -- PEP 723 + `uv run` is uniform
        across the fleet."""
        clients_dir = self._require_installed_clients_dir()
        client_path = os.path.join(clients_dir, "python-crucible.py")
        self.assertTrue(os.path.isfile(client_path),
                         f"installed client missing: {client_path}")
        result = self._uv_run_help(client_path)
        self.assertEqual(
            result.returncode, 0,
            f"`uv run {client_path} --help` failed under a sanitized env "
            f"(only crucible-axi + uv installed); stderr:\n{result.stderr}")
        self.assertTrue(
            result.stdout.strip(),
            "`uv run python-crucible.py --help` produced empty stdout")
        self.assertIn("python-crucible", result.stdout,
                      f"expected the client's own usage banner in stdout, "
                      f"got:\n{result.stdout}")

    # -- 2. PEP 723 SURVIVAL THROUGH THE WHEEL/INSTALL PIPELINE ----------

    def test_installed_clients_carry_intact_pep723_block(self):
        """The wheel + `uv pip install` pipeline must not strip or corrupt
        any of the seven clients' `# /// script` blocks: each installed copy
        must still declare `requires-python = ">=3.14"` and an EMPTY
        `dependencies = []` (the §S2/§S3 stub-landmine guard, re-asserted
        here against the INSTALLED artifact rather than the source
        checkout)."""
        clients_dir = self._require_installed_clients_dir()
        offenders = {}
        for stack in CLIENT_STACKS:
            client_path = os.path.join(clients_dir, f"{stack}-crucible.py")
            if not os.path.isfile(client_path):
                offenders[stack] = f"installed client missing: {client_path}"
                continue
            parsed = _parse_pep723_block(
                Path(client_path).read_text(encoding="utf-8"))
            if parsed is None:
                offenders[stack] = "no parseable PEP 723 block found"
            elif parsed.get("requires-python") != ">=3.14":
                offenders[stack] = (
                    f"requires-python={parsed.get('requires-python')!r}")
            elif parsed.get("dependencies") != []:
                offenders[stack] = f"dependencies={parsed.get('dependencies')!r}"
        self.assertEqual(
            offenders, {},
            f"installed clients with a broken/missing PEP 723 block: "
            f"{offenders}")

    def test_the_installed_package_lays_the_eda_client_down_and_names_it(self):
        """The wheel's own installer, run from the scratch venv: its
        `[fleet]` stage lays `eda-crucible.py` down under
        `<target>/clients/` byte-identical to the checkout's copy, and its
        `[manifest]` stage writes `crucible-clients.json` with `clients.eda`
        naming that file."""
        self._require_installed_clients_dir()
        venv_python = self.venv_python
        if venv_python is None:
            self.fail("the scratch venv has no interpreter to run the install")
        target = tempfile.mkdtemp(prefix="uv-env-gate-install-target-",
                                  dir=self.tmp_root)
        self.addCleanup(shutil.rmtree, target, ignore_errors=True)
        env = _sanitized_env()
        env["HOME"] = target
        env["XDG_CONFIG_HOME"] = os.path.join(target, ".config")
        env["XDG_DATA_HOME"] = os.path.join(target, ".local", "share")
        result = subprocess.run(
            [venv_python, "-c", _INSTALLED_FLEET_AND_MANIFEST_PROBE, target],
            cwd=self._fresh_run_dir(), env=env, capture_output=True,
            text=True, timeout=UV_TIMEOUT_SECONDS)
        self.assertEqual(
            result.returncode, 0,
            f"the installed [fleet] and [manifest] stages must run against "
            f"{target}; stderr:\n{result.stderr}")
        landed = Path(target, "clients", "eda-crucible.py")
        self.assertTrue(
            landed.is_file(),
            f"the installed package's [fleet] stage must lay "
            f"`eda-crucible.py` down at {landed}; landed: "
            f"{sorted(os.listdir(os.path.join(target, 'clients')))}")
        source = REPO_ROOT / "clients" / "eda-crucible.py"
        self.assertEqual(
            source.read_bytes(), landed.read_bytes(),
            f"the eda client laid down from the wheel must be byte-identical "
            f"to {source}")
        document = json.loads(
            Path(target, "crucible-clients.json").read_text(encoding="utf-8"))
        self.assertEqual(
            str(landed), document.get("clients", {}).get("eda"),
            f"`crucible-clients.json` must name the eda client under "
            f"`clients.eda`; got clients={document.get('clients')!r}")

    # -- 3. NEGATIVE CONTROL ----------------------------------------------

    def test_uv_run_fails_when_pep723_dependency_is_corrupted(self):
        """Proves the gate has BITE. A copy of the installed
        bun-crucible.py with its PEP 723 `dependencies` corrupted to name a
        package that cannot possibly exist MUST make `uv run` FAIL (a
        clean 0-exit here would mean guarantees 1-2 above pass vacuously,
        regardless of what the script's metadata says)."""
        clients_dir = self._require_installed_clients_dir()
        source_path = os.path.join(clients_dir, "bun-crucible.py")
        corrupt_dir = tempfile.mkdtemp(prefix="cr046-corrupt-",
                                        dir=self.tmp_root)
        self.addCleanup(shutil.rmtree, corrupt_dir, ignore_errors=True)
        # The copy sits under the scratch install's `clients/`, so its
        # install is `corrupt_dir` and never the temp root above it.
        os.makedirs(os.path.join(corrupt_dir, "clients"))
        corrupt_path = os.path.join(corrupt_dir, "clients", "corrupt-bun-crucible.py")

        text = Path(source_path).read_text(encoding="utf-8")
        corrupted = text.replace(
            "# dependencies = []",
            f'# dependencies = ["{CORRUPT_DEPENDENCY}"]')
        self.assertNotEqual(
            corrupted, text,
            "failed to corrupt the PEP 723 dependencies line -- the "
            "installed client's dependencies declaration must have "
            "changed shape")
        Path(corrupt_path).write_text(corrupted, encoding="utf-8")

        result = self._uv_run_help(corrupt_path)

        self.assertNotEqual(
            result.returncode, 0,
            f"expected `uv run` to FAIL against a corrupted PEP 723 "
            f"dependency, but it exited 0. stdout:\n{result.stdout}")
        self.assertIn(
            "definitely-not-a-real-package-xyzzy", result.stderr,
            f"expected the resolver failure to name the bogus dependency "
            f"on stderr; got:\n{result.stderr}")

    # -- 4. THE CRUCIBLE-GATE WHEEL THE INSTALLED PACKAGE BUILDS ----------

    def _child_env(self, home):
        """A sanitized environment whose home, config, data and cache all sit
        under `home`, with pip reading no configuration file, so no child
        reads or writes the operator's."""
        env = _sanitized_env()
        env.pop("CRUCIBLE_STREAM", None)
        env["HOME"] = home
        env["XDG_CONFIG_HOME"] = os.path.join(home, ".config")
        env["XDG_DATA_HOME"] = os.path.join(home, ".local", "share")
        env["XDG_CACHE_HOME"] = os.path.join(home, ".cache")
        env["PIP_CONFIG_FILE"] = os.devnull
        env["PIP_NO_INPUT"] = "1"
        env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
        return env

    def _scratch_venv_python(self) -> str:
        """The scratch venv's interpreter, once the wheel is installed there."""
        self._require_installed_clients_dir()
        venv_python = self.venv_python
        if venv_python is None:
            self.fail("the scratch venv has no interpreter to run the install")
        return venv_python

    def _uv(self) -> str:
        if UV_BINARY is None:
            self.fail("`uv` is not on PATH")
        return UV_BINARY

    def _scratch_dir(self, prefix):
        directory = tempfile.mkdtemp(prefix=prefix, dir=self.tmp_root)
        self.addCleanup(shutil.rmtree, directory, ignore_errors=True)
        return directory

    def _install_with_the_installed_package(self):
        """Run the installed package's `[fleet]` and `[manifest]` stages into
        a scratch target; answer the target and the manifest it wrote."""
        venv_python = self._scratch_venv_python()
        target = self._scratch_dir("uv-env-gate-wheel-target-")
        result = subprocess.run(
            [venv_python, "-c", _INSTALLED_FLEET_AND_MANIFEST_PROBE, target],
            cwd=self._fresh_run_dir(), env=self._child_env(target),
            capture_output=True, text=True, timeout=UV_TIMEOUT_SECONDS)
        self.assertEqual(
            result.returncode, 0,
            f"the installed [fleet] and [manifest] stages must run against "
            f"{target}; stderr:\n{result.stderr}")
        document = json.loads(
            Path(target, "crucible-clients.json").read_text(encoding="utf-8"))
        return target, document

    def _require_gate_wheel(self, target, version):
        wheel = gate_wheel_path(target, version)
        self.assertTrue(
            os.path.isfile(wheel),
            f"the installed package's fleet stage must build "
            f"{gate_wheel_name(version)} into {os.path.dirname(wheel)}; the "
            f"target holds {sorted(os.listdir(target))}")
        return wheel

    def _venv_with_the_wheel(self, interpreter, wheel, home):
        """A fresh venv made by `interpreter -m venv` (pip from the
        interpreter's own bundled copy, offline), with `wheel` pip-installed
        into it from the file alone; answer the venv's interpreter."""
        venv_dir = os.path.join(home, "venv")
        env = self._child_env(home)
        made = subprocess.run(
            [interpreter, "-m", "venv", venv_dir], cwd=home, env=env,
            capture_output=True, text=True, timeout=VENV_TIMEOUT_SECONDS)
        self.assertEqual(made.returncode, 0,
                         f"`{interpreter} -m venv` failed; stderr:\n{made.stderr}")
        venv_python = os.path.join(venv_dir, "bin", "python")
        installed = subprocess.run(
            [venv_python, "-m", "pip", "install", "--no-index", "--no-deps", wheel],
            cwd=home, env=env, capture_output=True, text=True,
            timeout=VENV_TIMEOUT_SECONDS)
        self.assertEqual(
            installed.returncode, 0,
            f"`pip install {wheel}` into a scratch venv must succeed; "
            f"stdout:\n{installed.stdout}\nstderr:\n{installed.stderr}")
        return venv_python, venv_dir

    def _copy_of_the_installed_package(self):
        """A copy of the scratch venv's installed `crucible_axi` under a
        fresh root; answer the root."""
        clients_dir = self._require_installed_clients_dir()
        if clients_dir is None:
            self.fail("no installed crucible_axi package to copy")
        package_dir = os.path.dirname(clients_dir)
        root = self._scratch_dir("uv-env-gate-package-copy-")
        shutil.copytree(package_dir, os.path.join(root, "crucible_axi"),
                        ignore=shutil.ignore_patterns("__pycache__"))
        return root

    def _packaged_gate_source(self, root):
        """The copied package's gate source files, each asserted present."""
        paths = [os.path.join(root, "crucible_axi", path) for path in GATE_SOURCE_FILES]
        missing = [path for path in paths if not os.path.isfile(path)]
        self.assertEqual(
            missing, [],
            f"the installed crucible-axi package carries the gate source under "
            f"crucible_axi/packages/crucible-gate; missing: {missing}")
        return paths

    def _run_copied_fleet_stage(self, root, target):
        env = self._child_env(target)
        env["PYTHONPATH"] = root
        return subprocess.run(
            [self._scratch_venv_python(), "-c", _COPIED_PACKAGE_FLEET_PROBE, target, root],
            cwd=self._fresh_run_dir(), env=env, capture_output=True, text=True,
            timeout=UV_TIMEOUT_SECONDS)

    def test_the_installed_package_builds_the_gate_wheel_the_manifest_lists(self):
        target, document = self._install_with_the_installed_package()
        version = document["version"]
        wheel = self._require_gate_wheel(target, version)
        self.assertEqual(
            [gate_wheel_name(version)], gate_wheels_in(target),
            "`wheels/` holds exactly one gate wheel, named with the manifest's version")
        self.assertEqual(
            {"path": wheel, "version": version}, document.get(GATE_HELPER_KEY),
            f"the manifest lists the gate wheel as `{GATE_HELPER_KEY}`; got "
            f"{document.get(GATE_HELPER_KEY)!r}")
        self.assertEqual([], record_problems(wheel), f"the RECORD of {wheel}")
        self.assertEqual([], metadata_problems(wheel, version),
                         f"the METADATA and WHEEL of {wheel}")
        self.assertEqual(
            [], sorted(name for name in os.listdir(os.path.join(target, "clients"))
                       if name.endswith(".whl")),
            "the gate wheel is not written under clients/")

    def test_the_gate_wheel_pip_installs_into_a_scratch_venv_and_imports(self):
        target, document = self._install_with_the_installed_package()
        version = document["version"]
        wheel = self._require_gate_wheel(target, version)
        home = self._scratch_dir("uv-env-gate-pip-venv-")
        venv_python, _ = self._venv_with_the_wheel(sys.executable, wheel, home)
        imported = subprocess.run(
            [venv_python, "-I", "-c",
             "import crucible_gate; print(crucible_gate.API_VERSION, crucible_gate.__version__)"],
            cwd=self._fresh_run_dir(), env=self._child_env(home),
            capture_output=True, text=True, timeout=UV_TIMEOUT_SECONDS)
        self.assertEqual(imported.returncode, 0,
                         f"`import crucible_gate` failed; stderr:\n{imported.stderr}")
        self.assertEqual(
            f"1 {version}", imported.stdout.strip(),
            "the installed module reports API_VERSION 1 and, read from the "
            "installed distribution's metadata, the install's version")

    def _floor_python(self):
        """The Python the gate package's floor names, found through uv and
        never downloaded; the test is skipped, naming why, without one."""
        found = subprocess.run(
            [self._uv(), "python", "find", GATE_FLOOR_PYTHON, "--no-python-downloads"],
            cwd=self._fresh_run_dir(), env=_uv_env(), capture_output=True,
            text=True, timeout=UV_TIMEOUT_SECONDS)
        if found.returncode != 0 or not found.stdout.strip():
            self.skipTest(
                f"no Python {GATE_FLOOR_PYTHON} interpreter on this machine: "
                f"`uv python find {GATE_FLOOR_PYTHON} --no-python-downloads` "
                f"exited {found.returncode}: {found.stderr.strip()}")
        return found.stdout.strip()

    def test_the_gate_wheel_runs_a_streaming_gate_script_in_a_bare_python_3_12_venv(self):
        target, document = self._install_with_the_installed_package()
        wheel = self._require_gate_wheel(target, document["version"])
        floor_python = self._floor_python()
        home = self._scratch_dir("uv-env-gate-py312-venv-")
        venv_python, venv_dir = self._venv_with_the_wheel(floor_python, wheel, home)
        script = os.path.join(home, "gate_script.py")
        Path(script).write_text(GATE_SCRIPT, encoding="utf-8")
        stream = os.path.join(home, "stream.ndjson")
        env = self._child_env(home)
        env["CRUCIBLE_STREAM"] = stream
        result = subprocess.run(
            [venv_python, "-I", script], cwd=self._fresh_run_dir(), env=env,
            capture_output=True, text=True, timeout=UV_TIMEOUT_SECONDS)

        self.assertIn(f"interpreter {GATE_FLOOR_PYTHON}", result.stderr.splitlines(),
                      f"the script runs under Python {GATE_FLOOR_PYTHON}; stderr:\n"
                      f"{result.stderr}")
        module_lines = [line for line in result.stderr.splitlines()
                        if line.startswith("module ")]
        self.assertEqual(1, len(module_lines), result.stderr)
        self.assertTrue(
            os.path.realpath(module_lines[0][len("module "):]).startswith(
                os.path.realpath(venv_dir) + os.sep),
            f"crucible_gate is imported from the venv it was installed into, "
            f"{venv_dir}; got {module_lines[0]}")
        self.assertEqual(GATE_SCRIPT_STDOUT, result.stdout.splitlines(),
                         f"stderr:\n{result.stderr}")
        self.assertEqual(1, result.returncode,
                         f"a failed check exits 1; stderr:\n{result.stderr}")
        events = [json.loads(line) for line in
                  Path(stream).read_text(encoding="utf-8").splitlines()]
        self.assertEqual(5, len(events), f"run-start, three test-ends, run-end: {events}")
        self.assertEqual("run-start", events[0].get("event"), events)
        self.assertNotIn("total", events[0], "run-start carries no total")
        self.assertEqual(
            GATE_SCRIPT_CHECKS,
            [(event.get("name"), event.get("status"),
              (event.get("failure") or {}).get("message"))
             for event in events[1:4] if event.get("event") == "test-end"],
            f"one test-end per check and skip: {events[1:4]}")
        run_end = events[4]
        self.assertEqual(
            ("run-end", 1, 1, 1),
            (run_end.get("event"), run_end.get("passed"), run_end.get("failed"),
             run_end.get("pending")),
            f"run-end counts one pass, one fail, one pending: {run_end}")

    def test_the_gate_wheel_runs_a_perfboard_capture_in_a_bare_python_3_12_venv(self):
        target, document = self._install_with_the_installed_package()
        version = document["version"]
        wheel = self._require_gate_wheel(target, version)
        floor_python = self._floor_python()
        home = self._scratch_dir("uv-env-gate-py312-perfboard-")
        venv_python, _ = self._venv_with_the_wheel(floor_python, wheel, home)
        project = Path(home, "project")
        board = project / PERFBOARD_DOCUMENT
        board.parent.mkdir(parents=True)
        board.write_bytes(PERFBOARD_DOCUMENT_BYTES)
        server_bin = Path(home, "server-bin")
        server_log = Path(home, "server-log.ndjson")
        perfboard_stub.install_stub(
            server_bin, server_log,
            perfboard_stub.default_config(server_version=PERFBOARD_STUB_VERSION),
            config_path=Path(home, "stub-config.json"))
        env = self._child_env(home)
        env["PATH"] = str(server_bin)
        result = subprocess.run(
            [venv_python, "-I", "-m", PERFBOARD_CAPTURE_MODULE, "capture",
             PERFBOARD_DOCUMENT, PERFBOARD_RESULTS, "--height-limit-mm", "21.6",
             "--agent", PERFBOARD_AGENT],
            cwd=project, env=env, capture_output=True, text=True,
            timeout=UV_TIMEOUT_SECONDS)

        self.assertEqual(
            0, result.returncode,
            f"`python -m {PERFBOARD_CAPTURE_MODULE} capture` in a bare Python "
            f"{GATE_FLOOR_PYTHON} venv holding only the gate wheel must capture "
            f"the board; stdout:\n{result.stdout}\nstderr:\n{result.stderr}")
        results = project / PERFBOARD_RESULTS
        self.assertEqual(
            sorted(f"{tool}.json" for tool in perfboard_stub.CAPTURED_TOOLS),
            sorted(os.listdir(results)), "one result file per tool")
        digest = hashlib.sha256(PERFBOARD_DOCUMENT_BYTES).hexdigest()
        for tool in perfboard_stub.CAPTURED_TOOLS:
            with self.subTest(tool=tool):
                written = json.loads(Path(results, f"{tool}.json").read_text(encoding="utf-8"))
                self.assertEqual(perfboard_stub.DEFAULT_RESULTS[tool], written["result"])
                self.assertEqual(
                    (tool, PERFBOARD_STUB_VERSION, PERFBOARD_DOCUMENT, digest, PERFBOARD_AGENT),
                    (written["tool"], written["perfboard_studio_version"], written["document"],
                     written["document_sha256"], written["captured_by"]))
        self.assertEqual(
            list(perfboard_stub.CAPTURED_TOOLS),
            [name for name, _ in perfboard_stub.tool_calls(server_log)
             if name != "set_height_limit"],
            "the capture asks the server for each tool once, in order")
        initialize = [message for message in perfboard_stub.received(server_log)
                      if message.get("method") == "initialize"]
        self.assertEqual(1, len(initialize), initialize)
        self.assertEqual(
            version, initialize[0]["params"]["clientInfo"]["version"],
            "the capture that ran is the installed wheel's: it names the "
            "installed distribution's version")

    def test_the_installed_package_builds_the_same_wheel_bytes_whatever_the_source_mtime(self):
        root = self._copy_of_the_installed_package()
        sources = self._packaged_gate_source(root)
        first_target = self._scratch_dir("uv-env-gate-repro-first-")
        first = self._run_copied_fleet_stage(root, first_target)
        self.assertEqual(first.returncode, 0, f"stderr:\n{first.stderr}")
        for path in sources:
            os.utime(path, ns=(SOURCE_MTIME_NS, SOURCE_MTIME_NS))
        second_target = self._scratch_dir("uv-env-gate-repro-second-")
        second = self._run_copied_fleet_stage(root, second_target)
        self.assertEqual(second.returncode, 0, f"stderr:\n{second.stderr}")
        first_wheels = gate_wheels_in(first_target)
        self.assertEqual(1, len(first_wheels),
                         f"one gate wheel in {first_target}/wheels: {first_wheels}")
        self.assertEqual(first_wheels, gate_wheels_in(second_target))
        self.assertEqual(
            Path(first_target, "wheels", first_wheels[0]).read_bytes(),
            Path(second_target, "wheels", first_wheels[0]).read_bytes(),
            "the same source and version build the same wheel bytes, whatever "
            "the source files' timestamps")

    def test_a_missing_packaged_gate_source_fails_the_fleet_stage_naming_it(self):
        root = self._copy_of_the_installed_package()
        module_source = self._packaged_gate_source(root)[1]
        os.remove(module_source)
        target = self._scratch_dir("uv-env-gate-missing-source-")
        result = self._run_copied_fleet_stage(root, target)
        self.assertNotEqual(
            WRONG_PACKAGE_EXIT, result.returncode,
            f"the probe must run the copied package; stderr:\n{result.stderr}")
        self.assertNotEqual(
            0, result.returncode,
            f"a missing packaged gate source fails the fleet stage; it exited 0. "
            f"stderr:\n{result.stderr}")
        self.assertIn(
            module_source, result.stderr,
            f"the failure names the missing file {module_source}; stderr:\n"
            f"{result.stderr}")

    def test_a_missing_packaged_perfboard_capture_module_fails_the_fleet_stage_naming_it(self):
        root = self._copy_of_the_installed_package()
        capture_source = self._packaged_gate_source(root)[2]
        self.assertTrue(capture_source.endswith("perfboard.py"), capture_source)
        os.remove(capture_source)
        target = self._scratch_dir("uv-env-gate-missing-capture-")
        result = self._run_copied_fleet_stage(root, target)
        self.assertNotEqual(
            WRONG_PACKAGE_EXIT, result.returncode,
            f"the probe must run the copied package; stderr:\n{result.stderr}")
        self.assertNotEqual(
            0, result.returncode,
            f"a missing packaged capture module fails the fleet stage; it exited 0. "
            f"stderr:\n{result.stderr}")
        self.assertIn(
            capture_source, result.stderr,
            f"the failure names the missing file {capture_source}; stderr:\n"
            f"{result.stderr}")
        self.assertEqual(
            [], gate_wheels_in(target),
            f"no gate wheel is laid down without its capture module: {target}")


if __name__ == "__main__":
    unittest.main()
