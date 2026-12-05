"""The `crucible-axi` console script of the installed wheel runs the
orchestrator.

CR-CRU-042 §S1: the wheel's `crucible-axi` entry point names a real callable.
The wheel is built from the checkout as the release builds it
(`python -m build --wheel --no-isolation`), installed into a bare scratch
venv by `uv pip install`, as an operator installs it, and the script that
install put on the venv's `bin/` is run.

Everything lives under one scratch directory: the wheel, the venv and a uv
cache no operator setting reaches.
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client.wheel_build_modules import build_modules_gap

REPO_ROOT = Path(__file__).resolve().parents[3]
TIMEOUT_SECONDS = 600


class TheInstalledWheelRunsCrucibleAxiTest(unittest.TestCase):

    def setUp(self):
        gap = build_modules_gap()
        self.assertIsNone(gap, gap)
        uv = shutil.which("uv")
        self.assertIsNotNone(uv, "the wheel is installed through `uv pip install`")
        assert uv is not None
        self.scratch = Path(tempfile.mkdtemp(prefix="installed-crucible-axi-"))
        self.addCleanup(shutil.rmtree, self.scratch, True)
        self.uv = uv

    def run_in_scratch(self, argv, env=None):
        return subprocess.run(argv, cwd=self.scratch, env=env, capture_output=True,
                              text=True, timeout=TIMEOUT_SECONDS, check=False)

    def installed_script(self):
        dist = self.scratch / "dist"
        built = subprocess.run(
            [sys.executable, "-m", "build", "--wheel", "--no-isolation", "--outdir", str(dist)],
            cwd=REPO_ROOT, capture_output=True, text=True, timeout=TIMEOUT_SECONDS, check=False)
        wheels = sorted(dist.glob("*.whl"))
        self.assertEqual(len(wheels), 1, f"one wheel built; stderr={built.stderr[-1500:]!r}")
        venv = self.scratch / "venv"
        made = self.run_in_scratch([sys.executable, "-m", "venv", "--without-pip", str(venv)])
        self.assertEqual(made.returncode, 0, made.stderr[-1500:])
        env = {k: v for k, v in os.environ.items()
               if k not in ("VIRTUAL_ENV", "PYTHONPATH", "UV_CONFIG_FILE")}
        env["UV_CACHE_DIR"] = str(self.scratch / "uv-cache")
        env["UV_NO_CONFIG"] = "1"
        installed = self.run_in_scratch(
            [self.uv, "pip", "install", "--offline", "--no-deps",
             "--python", str(venv / "bin" / "python"), str(wheels[0])], env=env)
        self.assertEqual(installed.returncode, 0, installed.stderr[-1500:])
        return venv / "bin" / "crucible-axi"

    def test_the_installed_console_script_runs_the_orchestrators_parser(self):
        script = self.installed_script()
        self.assertTrue(script.is_file(), f"the install put no {script}")
        env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH",)}
        ran = self.run_in_scratch([str(script), "--help"], env=env)
        where = f"exit={ran.returncode} stdout={ran.stdout[-800:]!r} stderr={ran.stderr[-800:]!r}"
        self.assertEqual(ran.returncode, 0, where)
        self.assertTrue(ran.stdout.startswith("usage: crucible-axi"), where)
        self.assertEqual(ran.stderr, "", where)


if __name__ == "__main__":
    unittest.main()
