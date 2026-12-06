"""The `crucible-gate` wheel the install builds, as its consumers see it.

The install's fleet stage builds `crucible_gate-<version>-py3-none-any.whl`
from the packaged gate source, writes it into `<target-dir>/wheels/` and the
manifest lists it as `gate_helper: {path, version}`. Three suites check that
wheel -- the in-process install, the `crucible-axi install` entry point, and
the wheel installed into a scratch venv -- so its name, its contents and the
checks of its `RECORD`, `WHEEL` and `METADATA` are declared once, here.

Not named `test_*`, so unittest discovery never collects it as a suite.
Holds no `TestCase` and no test.
"""

import base64
import csv
import hashlib
import io
import os
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

#: The directory under `<target-dir>` the wheel is written into, beside
#: `clients/`.
WHEELS_DIRNAME = "wheels"

#: The manifest key listing the wheel.
GATE_HELPER_KEY = "gate_helper"

#: Every gate wheel, whatever its version, in `<target-dir>/wheels/`.
GATE_WHEEL_GLOB = "crucible_gate-*.whl"

#: The gate package's source in the checkout, and the files of it the
#: crucible-axi sdist carries (relative to the checkout root) and the wheel
#: carries under `crucible_axi/`.
GATE_SOURCE_DIR = REPO_ROOT / "packages" / "crucible-gate"
GATE_SOURCE_FILES = (
    "packages/crucible-gate/pyproject.toml",
    "packages/crucible-gate/src/crucible_gate/__init__.py",
    "packages/crucible-gate/src/crucible_gate/perfboard.py",
)
GATE_SOURCE_IN_WHEEL = tuple(f"crucible_axi/{path}" for path in GATE_SOURCE_FILES)

#: The module the gate wheel installs, and its source in the checkout.
GATE_MODULE_IN_WHEEL = "crucible_gate/__init__.py"
GATE_MODULE_SOURCE = GATE_SOURCE_DIR / "src" / "crucible_gate" / "__init__.py"

#: The Perfboard Studio capture module the gate wheel installs beside it, and
#: its source in the checkout.
GATE_PERFBOARD_IN_WHEEL = "crucible_gate/perfboard.py"
GATE_PERFBOARD_SOURCE = GATE_SOURCE_DIR / "src" / "crucible_gate" / "perfboard.py"

#: Every module the gate wheel installs.
GATE_MODULES_IN_WHEEL = (GATE_MODULE_IN_WHEEL, GATE_PERFBOARD_IN_WHEEL)

#: The dist-info files the gate wheel holds.
GATE_DIST_INFO_FILES = ("METADATA", "WHEEL", "RECORD")

#: The interpreter floor the gate package declares.
GATE_REQUIRES_PYTHON = ">=3.12"


def gate_wheel_name(version):
    """The gate wheel's file name for `version`."""
    return f"crucible_gate-{version}-py3-none-any.whl"


def gate_wheel_path(target_dir, version):
    """Where the install writes the gate wheel for `version` under `target_dir`."""
    return os.path.join(target_dir, WHEELS_DIRNAME, gate_wheel_name(version))


def gate_wheels_in(target_dir):
    """The names of every gate wheel in `<target_dir>/wheels/`, sorted."""
    directory = Path(target_dir, WHEELS_DIRNAME)
    if not directory.is_dir():
        return []
    return sorted(path.name for path in directory.glob(GATE_WHEEL_GLOB))


def expected_wheel_members(version):
    """The archive members the gate wheel for `version` holds, sorted."""
    dist_info = f"crucible_gate-{version}.dist-info"
    return sorted(list(GATE_MODULES_IN_WHEEL)
                  + [f"{dist_info}/{name}" for name in GATE_DIST_INFO_FILES])


def _record_digest(data):
    """`sha256=<urlsafe base64, no padding>` of `data`, as a wheel RECORD states it."""
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=")
    return "sha256=" + digest.decode("ascii")


def record_row(wheel_path, member):
    """The `(hash, size)` the wheel's one `RECORD` states for `member`, or None
    when it lists no such member (or the wheel holds no single RECORD)."""
    with zipfile.ZipFile(wheel_path) as archive:
        records = [name for name in archive.namelist() if name.endswith(".dist-info/RECORD")]
        if len(records) != 1:
            return None
        rows = list(csv.reader(io.StringIO(archive.read(records[0]).decode("utf-8"))))
    for row in rows:
        if len(row) == 3 and row[0] == member:
            return row[1], row[2]
    return None


def expected_record_row(data):
    """The `(hash, size)` a wheel `RECORD` states for a member holding `data`."""
    return _record_digest(data), str(len(data))


def record_problems(wheel_path):
    """Every way the wheel's `RECORD` disagrees with its archive, as text.

    The RECORD must list every member exactly once; each member other than the
    RECORD itself with `sha256=<urlsafe base64, no padding>` of its bytes and
    its size in bytes; the RECORD itself with an empty hash and size. An empty
    list is a RECORD pip will accept."""
    with zipfile.ZipFile(wheel_path) as archive:
        names = archive.namelist()
        records = [name for name in names if name.endswith(".dist-info/RECORD")]
        if len(records) != 1:
            return [f"the wheel holds {len(records)} dist-info RECORD files: {records}"]
        record_name = records[0]
        rows = list(csv.reader(io.StringIO(archive.read(record_name).decode("utf-8"))))
        problems = []
        listed = [row[0] for row in rows if row]
        if sorted(listed) != sorted(names):
            problems.append(f"RECORD lists {sorted(listed)}; the archive holds {sorted(names)}")
        for row in rows:
            if not row:
                continue
            if len(row) != 3:
                problems.append(f"RECORD row {row} does not have three fields")
                continue
            path, digest, size = row
            if path == record_name:
                if (digest, size) != ("", ""):
                    problems.append(f"RECORD lists itself with hash {digest!r} and size {size!r}; "
                                    "both must be empty")
                continue
            if path not in names:
                continue
            data = archive.read(path)
            if digest != _record_digest(data):
                problems.append(f"{path}: RECORD hash {digest!r}, the bytes hash to "
                                f"{_record_digest(data)!r}")
            if size != str(len(data)):
                problems.append(f"{path}: RECORD size {size!r}, the bytes are {len(data)}")
        return problems


def _header_lines(text):
    """The header lines of an RFC 822-style `METADATA` or `WHEEL` file."""
    return text.split("\n\n", 1)[0].splitlines()


def metadata_problems(wheel_path, version):
    """Every way the wheel's `METADATA` and `WHEEL` fall short of a pure-Python
    `crucible-gate` `version` wheel pip installs, as text."""
    dist_info = f"crucible_gate-{version}.dist-info"
    problems = []
    with zipfile.ZipFile(wheel_path) as archive:
        names = archive.namelist()
        for name in ("METADATA", "WHEEL"):
            if f"{dist_info}/{name}" not in names:
                problems.append(f"no {dist_info}/{name} in the wheel: {sorted(names)}")
        if problems:
            return problems
        metadata = _header_lines(archive.read(f"{dist_info}/METADATA").decode("utf-8"))
        wheel = _header_lines(archive.read(f"{dist_info}/WHEEL").decode("utf-8"))
    for line in ("Name: crucible-gate", f"Version: {version}",
                 f"Requires-Python: {GATE_REQUIRES_PYTHON}"):
        if line not in metadata:
            problems.append(f"METADATA lacks the line {line!r}: {metadata}")
    if not any(line.startswith("Metadata-Version: ") for line in metadata):
        problems.append(f"METADATA declares no Metadata-Version: {metadata}")
    for line in ("Wheel-Version: 1.0", "Root-Is-Purelib: true", "Tag: py3-none-any"):
        if line not in wheel:
            problems.append(f"WHEEL lacks the line {line!r}: {wheel}")
    return problems


def wheel_member_bytes(wheel_path, member):
    """The bytes of `member` in the wheel at `wheel_path`."""
    with zipfile.ZipFile(wheel_path) as archive:
        return archive.read(member)


def wheel_members(wheel_path):
    """The wheel's archive members, sorted."""
    with zipfile.ZipFile(wheel_path) as archive:
        return sorted(archive.namelist())
