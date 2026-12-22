"""CR-CRU-009 §S2 — the discovery manifest (`crucible-clients.json`).

The manifest is the Model-B pre-flight contract: a stable-schema JSON document
mapping each of the seven client stacks to its installed `*-crucible.py` path,
carrying a version and the STATUS-CONTRACT reference. `write_manifest` OVERWRITES
(never appends) so re-running install converges on a single document, and
`run_manifest_stage` reports `converged` when the on-disk JSON already
byte-matches what a fresh build would write.

CR-CRU-090 §S2 also makes this module the home of `source_clients_dir()` — THE
single resolver for the SOURCE client-fleet directory, which both
`crucible_axi/cli.py` (loading the shared envelope/codec by path) and
`install.run_fleet_stage` (copying the packaged fleet files) call. It lives HERE
because `cli` imports `install`, so `install` importing `cli` back would be
circular; `manifest` is imported by both, so neither has to import the other.
"""

# pi-lens-ignore: I001 — pi-lens lints with its own ruff configuration, which sets no target version, so ruff files `tomllib` as third-party whatever the declared floor
from __future__ import annotations

import hashlib
import importlib.metadata
import json
import os
import tomllib
from pathlib import Path

# The seven client stacks that ship a `*-crucible.py` client — exactly these,
# no extras (a clientless stack such as vscode must NOT appear here).
CLIENT_STACKS = ("bun", "python", "rust", "mvn", "arduino", "go", "eda")

MANIFEST_FILENAME = "crucible-clients.json"

# CR-CRU-139 §S1a — where the install RECORDS what it wrote into each
# operator-editable file it authored. INTERNAL state, deliberately not a key in
# `crucible-clients.json`: that document is the published consumer contract
# (its top-level key set is pinned as an exact set), and a record of our own
# bytes is not something any consumer of it should read. Hidden, JSON, and
# removed by the same `--purge` that removes the files it describes.
INSTALL_RECORD_FILENAME = ".crucible-install-record.json"

# The record's one top-level key: `{"authored": {<abs path>: <sha256 hex>}}`.
RECORD_AUTHORED_KEY = "authored"

# CR-CRU-131 §S1c — the operator-editable configuration the installer LAYS DOWN
# at `<target-dir>`, beside the manifest that declares it.
#
# It is a byte copy of the client fleet's OWN shipped `crucible.toml` (package
# data beside the fleet, `source_clients_dir()`), so the file an operator edits
# and the declarations the fleet falls back to are ONE datum rather than a
# template that can drift from the numbers the code actually uses. It arrives
# commented, carrying each limit's description, recommendation and supportable
# range: an install that only ships defaults gives the operator nothing to
# edit, and a checkout-only file gives an installed deployment nothing to read.
CONFIG_FILENAME = "crucible.toml"
# The stack-declaration schema, shipped beside the clients as a fleet file and
# listed in the manifest as `declaration_schema`.
DECLARATION_SCHEMA_FILENAME = "crucible-declaration.schema.json"
# The session report schema, shipped beside the clients as a fleet file and
# listed in the manifest as `session_report_schema`.
SESSION_REPORT_SCHEMA_FILENAME = "crucible-session-report.schema.json"

# CR-CRU-139 §S1a — the TOML vocabulary of the two configuration files this
# module lays down, declared ONCE. `install` READS the server's declarations
# (the listener and the range it may be probed out of) and this module WRITES
# the resolved answer back into the files it wrote; a table or key name spelled
# in both modules is one rename away from an installer that reads `[server]`
# and writes `[servers]` with nothing saying so.
SERVER_TABLE = "server"
SERVER_HOST_KEY = "host"
SERVER_PORT_KEY = "port"
SERVER_PORT_RANGE_MIN_KEY = "port_range_min"
SERVER_PORT_RANGE_MAX_KEY = "port_range_max"
CLIENT_TABLE = "client"
CLIENT_URL_KEY = "url"

# The commented block the `[client]` table arrives as when the install writes
# the board URL into a file whose template does not declare one. The operator's
# file is DOCUMENTATION as much as it is configuration (the whole reason the
# shipped templates are commented), so a table appended to it carries its own
# sentence rather than landing as a bare key nobody can interpret.
_CLIENT_TABLE_BLOCK = """
# ── The BOARD this project reports to ────────────────────────────────────
#
# The installer wrote this URL from the port the server provisioned on this
# machine listens on, so this machine's clients post to the board it serves.
# Edit it to point this install at another board; a re-install never
# overwrites it.
"""

# CR-CRU-090 §S2 — the two candidates for the SOURCE client fleet, derived from
# this package's own location: the repo checkout's `clients/` beside the
# package, then the wheel's force-included `crucible_axi/clients` package data.
_HERE = os.path.dirname(os.path.abspath(__file__))
_CLIENTS_CANDIDATES = (
    os.path.join(os.path.dirname(_HERE), "clients"),   # source checkout (repo root)
    os.path.join(_HERE, "clients"),                    # installed package data
)


# The `crucible-gate` package's SOURCE, resolved through candidates of its own
# (never through the client fleet's, which a caller may point elsewhere): the
# repo checkout's `packages/crucible-gate`, then the wheel's force-included
# `crucible_axi/packages/crucible-gate` package data.
_GATE_SOURCE_CANDIDATES = (
    os.path.join(os.path.dirname(_HERE), "packages", "crucible-gate"),
    os.path.join(_HERE, "packages", "crucible-gate"),
)

# The directory under `<target-dir>` the install writes the gate wheel into,
# beside `clients/`, and the wheel's distribution name as its file name and
# dist-info spell it.
WHEELS_DIRNAME = "wheels"
GATE_WHEEL_DISTRIBUTION = "crucible_gate"


def source_gate_dir() -> str:
    """The SOURCE `crucible-gate` package directory: the first existing
    candidate (source checkout first, installed package data second), falling
    back to the source-checkout candidate so a failure names a real location.
    Resolved at CALL time, as `source_clients_dir` is."""
    for candidate in _GATE_SOURCE_CANDIDATES:
        if os.path.isdir(candidate):
            return candidate
    return _GATE_SOURCE_CANDIDATES[0]


def gate_wheel_name(version: str) -> str:
    """The gate wheel's file name for `version`."""
    return f"{GATE_WHEEL_DISTRIBUTION}-{version}-py3-none-any.whl"


def gate_wheel_path(install_dir: str, version: str) -> str:
    """Where the install writes the gate wheel for `version`."""
    return os.path.join(install_dir, WHEELS_DIRNAME, gate_wheel_name(version))


def source_clients_dir() -> str:
    """The SOURCE client-fleet directory — THE single locus (CR-CRU-090 §S2).

    Returns the first existing candidate (source checkout first, installed
    package data second), falling back to the source-checkout candidate so a
    failure names the location an operator expects rather than an opaque
    interpreter-internal package path.

    Both consumers — `cli._load_client_module` and `install.run_fleet_stage` —
    call THIS function; neither keeps a private candidate list. The resolution
    is done at CALL time so an operator's on-disk layout (and a test's patch of
    this attribute) is always the one observed.
    """
    for candidate in _CLIENTS_CANDIDATES:
        if os.path.isdir(candidate):
            return candidate
    return _CLIENTS_CANDIDATES[0]


def operator_config_path(install_dir: str) -> str:
    """The operator-editable configuration under `install_dir` — the path the
    manifest publishes as `config` and the one `uninstall` reasons about."""
    return os.path.join(install_dir, CONFIG_FILENAME)


def shipped_config_path() -> str:
    """The SOURCE of that configuration: this package's own shipped limit
    declarations, which travel beside the fleet in the same package data.

    Resolved from `_CLIENTS_CANDIDATES` DIRECTLY rather than through
    `source_clients_dir()`, and the distinction is real rather than stylistic:
    that function answers "where is the SOURCE FLEET" — the packaged files
    `install.run_fleet_stage` copies — while this is the package's own data,
    consumed by a different stage and laid down at a different path. Pointing
    the fleet source elsewhere must not decide where the shipped declarations
    come from. Both derive from the one candidate list, so neither can drift.
    """
    for candidate in _CLIENTS_CANDIDATES:
        path = os.path.join(candidate, CONFIG_FILENAME)
        if os.path.isfile(path):
            return path
    return os.path.join(_CLIENTS_CANDIDATES[0], CONFIG_FILENAME)


def lay_down_config(source: str, destination: str) -> bool:
    """Copy an operator-editable configuration template to `destination`, and
    report whether this call WROTE it.

    NEVER overwrites — not even under `--force`, which is the one place this
    stage departs from the fleet's re-copy semantics and does so deliberately:
    an artifact is replaceable, an operator's configuration is DATA, and an
    upgrade that resets configuration is the defect §S1c exists to prevent.
    A missing SOURCE fails definitively with the path named, exactly as the
    fleet stage fails, rather than leaving a deployment with nothing to read.

    THE single lay-down (CR-CRU-138 §S2): the client's file at `<target-dir>`
    and the server's beside its own database are the same rule applied to two
    destinations, so a change to what "lay an operator's file down" means
    cannot reach one of them and miss the other.
    """
    if os.path.lexists(destination):
        return False
    if not os.path.isfile(source):
        raise FileNotFoundError(
            f"packaged limit defaults missing at source: {source}")
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    Path(destination).write_bytes(Path(source).read_bytes())
    return True


def lay_down_operator_config(target_dir: str) -> bool:
    """Lay the CLIENT fleet's operator-editable `crucible.toml` down under
    `target_dir`, from this package's own shipped declarations, and report
    whether this call WROTE it."""
    return lay_down_config(shipped_config_path(),
                           operator_config_path(target_dir))


# ---------------------------------------------------------------------------
# CR-CRU-139 §S1a — writing a resolved value into a file we just laid down,
# and RECORDING that we wrote it.
# ---------------------------------------------------------------------------


def _toml_literal(value) -> str:
    """`value` as a TOML scalar. Integers bare, everything else a basic string
    with the two characters TOML's basic strings cannot carry raw escaped."""
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    text = str(value).replace("\\", "\\\\").replace('"', '\\"')
    return f'"{text}"'


def _assigns(line: str, key: str) -> bool:
    """Whether `line` is a live (uncommented) assignment to `key`."""
    stripped = line.strip()
    if stripped.startswith("#") or "=" not in stripped:
        return False
    return stripped.split("=", 1)[0].strip() == key


def _table_body(lines: list[str], table: str) -> tuple[int, int] | None:
    """The `[start, end)` line range of `table`'s body, or None when the
    document declares no such table. The body ends at the next table header of
    any depth, so a `[limits.retention]` below `[server]` closes it."""
    header = f"[{table}]"
    start = None
    for index, line in enumerate(lines):
        stripped = line.strip()
        if start is None:
            if stripped == header:
                start = index + 1
            continue
        if stripped.startswith("[") and stripped.endswith("]"):
            return start, index
    return (start, len(lines)) if start is not None else None


def apply_setting(path: str, table: str, key: str, value, block: str = "") -> bytes:
    """Set `table`'s `key` to `value` in the TOML file at `path`; return the
    bytes now on disk.

    A LINE rewrite rather than a re-serialization, and that is the point: these
    files are documentation as much as they are configuration — every key sits
    under the commented paragraph explaining it — and a round-trip through a
    TOML emitter would hand the operator back a file with every one of those
    paragraphs gone. Only the assignment moves.

    An absent key is appended to its table; an absent TABLE is appended to the
    document, preceded by `block` (its own commented introduction) so a key an
    operator did not write still arrives explained.
    """
    text = _setting_text(Path(path).read_text(encoding="utf-8"), table, key,
                         value, block)
    Path(path).write_text(text, encoding="utf-8")
    return text.encode("utf-8")


def _setting_text(text: str, table: str, key: str, value, block: str = "",
                  newline: str = "\n") -> str:
    """`text` with `table`'s `key` set to `value`: the line rewrite
    `apply_setting` performs, on a string. `newline` is the line ending every
    line it ADDS carries, so a CRLF document stays CRLF; the lines it keeps
    are kept byte for byte."""
    assignment = f"{key} = {_toml_literal(value)}"
    lines = text.split("\n")
    body = _table_body(lines, table)
    if body is None:
        separator = "" if text.endswith("\n") else newline
        added = f"{block}[{table}]\n{assignment}\n".replace("\n", newline)
        return f"{text}{separator}{added}"
    start, end = body
    ending = newline[:-1]
    for index in range(start, end):
        if _assigns(lines[index], key):
            lines[index] = assignment + ending
            break
    else:
        insert = end
        while insert > start and not lines[insert - 1].strip():
            insert -= 1
        lines.insert(insert, assignment + ending)
    return "\n".join(lines)


def _parsed(data: bytes) -> dict:
    """`data` parsed as a TOML document; raises `ValueError` (a decode or
    TOML error) when it is not one."""
    return tomllib.loads(data.decode("utf-8"))


def _declared(document: dict, table: str, key: str):
    """Whether `document`'s `table` declares `key`, as `(table_ok, present,
    value)`: `table_ok` is False when `table` is there but is not a table."""
    body = document.get(table, {})
    if not isinstance(body, dict):
        return False, False, None
    return True, key in body, body.get(key)


def fill_key_label(table: str, key: str) -> str:
    """How a filled or refused key is named in the stage's output."""
    return f"[{table}] {key}"


def fill_absent_setting(path: str, table: str, key: str, value,
                        block: str = "") -> tuple[str, bytes | str | None]:
    """Write `table`'s `key = value` into the EXISTING file at `path` only if
    the key is absent, and say what happened.

    Answers `("filled", <the bytes before the fill>)`, `("present", None)`
    when the key is there in any form (it is the operator's, whatever its
    value), or `("notFilled", <reason>)`. It never raises: a file it cannot
    safely touch is left as it was and reported, and the install goes on.

    * Only a regular file (or a link to one) that parses is filled.
    * The file is read again immediately before the write, and written only
      when it is still exactly the bytes the decision was made on, so a
      `serve --port` that landed first wins. A race lost that way is told
      two ways: a key already present at the first read is `present` and
      silent; bytes that changed between that read and the re-read are
      reported `notFilled`, even when the change set the key.
    * A CRLF file stays CRLF.
    * The written file is parsed back; if it no longer parses or does not
      yield `value`, the original bytes are restored and the fill reported
      as not done.
    """
    if not os.path.isfile(path):
        return "notFilled", ("not a regular file, so the install does not "
                             "write into it")
    try:
        original = Path(path).read_bytes()
        try:
            document = _parsed(original)
        except ValueError as exc:
            return "notFilled", f"does not parse as TOML ({exc}), so it is left as it is"
        table_ok, present, _value = _declared(document, table, key)
        if not table_ok:
            return "notFilled", f"`{table}` is not a table, so it is left as it is"
        if present:
            return "present", None
        newline = "\r\n" if b"\r\n" in original else "\n"
        filled = _setting_text(original.decode("utf-8"), table, key, value,
                               block, newline).encode("utf-8")
        if Path(path).read_bytes() != original:
            return "notFilled", ("changed while the install was filling it, "
                                 "so it is left as it is")
        Path(path).write_bytes(filled)
        try:
            _ok, _present, written = _declared(
                _parsed(Path(path).read_bytes()), table, key)
        except ValueError:
            written = None
        if written != value:
            Path(path).write_bytes(original)
            return "notFilled", (
                f"the filled file would not parse back with {key} = "
                f"{_toml_literal(value)}, so its original bytes were restored")
    except OSError as exc:
        return "notFilled", f"could not be read or written ({exc})"
    return "filled", original


def install_record_path(target_dir: str) -> str:
    """Where the install records the bytes it authored, under `target_dir`."""
    return os.path.join(target_dir, INSTALL_RECORD_FILENAME)


def config_digest(data: bytes) -> str:
    """The recording of one file's contents — a SHA-256 of the bytes.

    A digest rather than a copy: the question it answers is only ever "is this
    still exactly what we wrote?", and keeping a second copy of an operator's
    configuration around would be a file nobody asked for and a second place
    for it to be read from by mistake.
    """
    return hashlib.sha256(data).hexdigest()


def recorded_config_digests(target_dir: str) -> dict:
    """What the install recorded writing, as `{<abs path>: <digest>}`.

    `{}` for an install that predates the record, for a hand-placed file, and
    for a record that cannot be read — all three mean the same thing (we cannot
    prove we wrote this), and the caller's fall-back to the shipped template is
    the fail-safe direction CR-CRU-131 §S1c set.
    """
    try:
        with open(install_record_path(target_dir), encoding="utf-8") as handle:
            record = json.load(handle)
    except (OSError, ValueError):
        return {}
    authored = record.get(RECORD_AUTHORED_KEY)
    if not isinstance(authored, dict):
        return {}
    return {path: digest for path, digest in authored.items()
            if isinstance(path, str) and isinstance(digest, str)}


def record_configs(target_dir: str, authored: dict) -> str | None:
    """MERGE `{<path>: <bytes>}` into the install record; return its path, or
    None when there was nothing to record.

    Merged rather than overwritten because a re-install authors only the files
    it actually wrote this time: a run that laid nothing down must not erase the
    provenance of what an earlier run did lay down, or `--purge` would start
    retaining files no operator ever touched.
    """
    if not authored:
        return None
    recorded = recorded_config_digests(target_dir)
    recorded.update({path: config_digest(data)
                     for path, data in authored.items()})
    path = install_record_path(target_dir)
    Path(path).write_text(
        json.dumps({RECORD_AUTHORED_KEY: recorded}, indent=2, sort_keys=True)
        + "\n", encoding="utf-8")
    return path


def package_version() -> str:
    """The installed `crucible-axi` version, or a dev placeholder when the
    package is not installed (running from the source checkout in C1).

    The ONE version source: the manifest's `version` and the gate wheel the
    fleet stage builds both read it here."""
    try:
        return importlib.metadata.version("crucible-axi")
    except importlib.metadata.PackageNotFoundError:
        return "0.0.0+dev"


def _packaged_schema_version(filename: str = DECLARATION_SCHEMA_FILENAME,
                             what: str = "declaration schema") -> int:
    """The integer `version` of a PACKAGED schema, `filename` beside the
    clients (the declaration schema unless named), the copy `[fleet]` lays
    down, so the manifest can list it with no installed fleet.

    Fail-fast, naming the path: a schema that is missing, is not JSON, is not
    an object, or has no integer `version` raises `ValueError`. A JSON boolean
    is not a version, so the check is `type(v) is int`, never `isinstance`.
    """
    path = os.path.join(source_clients_dir(), filename)
    try:
        text = Path(path).read_text(encoding="utf-8")
    except OSError as exc:
        raise ValueError(
            f"packaged {what} unreadable at {path}: {exc}") from exc
    try:
        document = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(
            f"packaged {what} at {path} is not JSON: {exc}") from exc
    if not isinstance(document, dict):
        raise ValueError(
            f"packaged {what} at {path} is not a JSON object")
    version = document.get("version")
    if type(version) is not int:
        raise ValueError(
            f"packaged {what} at {path} has no integer `version`"
            f" (found {version!r})")
    return version


def build_manifest(install_dir: str, server_config: str | None = None) -> dict:
    """Build the discovery manifest for clients laid down under `install_dir`.

    Returns a dict with the top-level keys `version`, `clients`, `status`,
    `config`, `shipped_config`, `declaration_schema` and
    `session_report_schema`, plus `server_config`
    when the install laid the server's file down. `clients` maps each of the seven stacks to its
    installed client path under `install_dir`; `status` references the
    STATUS-CONTRACT; `config` is the operator-editable configuration the
    install laid down (CR-CRU-131 §S1c — a file the installer WRITES belongs
    here like everything else it lays down, or automation cannot discover the
    file it is meant to edit). `config` names the ARTIFACT, not its payload:
    limits are what happens to be in that file today, and anything that
    legitimately joins it later costs no consumer a rename.

    CR-CRU-138 §S4 — `shipped_config` is the FLEET's own copy of the
    distribution's declarations, beside the module that reads them. It is
    package data rather than configuration, so it keeps a key of its own: one
    file doing both jobs is precisely the aliasing that made an operator's
    edits redefine the build's recommendations, and made an ordinary purge
    leave every client verb raising.

    CR-CRU-138 §S2 — `server_config` is the SERVER's operator-editable file,
    beside the server's own database. It is declared ONLY when a path is
    given, which is only when the install really wrote one: a board on another
    host owns that file, and publishing a path nothing here wrote would be the
    dangling-path defect CR-CRU-090 closed. Its absence is therefore a fact
    about this machine, not an omission.

    `declaration_schema` lists the installed stack-declaration schema as
    `{path, version}`. The version is read from the PACKAGED copy, so building
    the manifest needs no installed fleet; a malformed packaged schema raises.

    `session_report_schema` lists the installed session report schema the
    same way, as `{path, version}`, its version read from the packaged copy.

    `gate_helper` lists the `crucible-gate` wheel the fleet stage writes into
    `<install_dir>/wheels/` as `{path, version}`, its version the manifest's
    own; like `declaration_schema` it is computed from the path alone.
    """
    version = package_version()
    clients_dir = os.path.join(install_dir, "clients")
    clients = {
        stack: os.path.join(clients_dir, f"{stack}-crucible.py")
        for stack in CLIENT_STACKS
    }
    document = {
        "version": version,
        "clients": clients,
        "status": os.path.join(clients_dir, "STATUS-CONTRACT.md"),
        "config": operator_config_path(install_dir),
        "shipped_config": os.path.join(clients_dir, CONFIG_FILENAME),
        "declaration_schema": {
            "path": os.path.join(clients_dir, DECLARATION_SCHEMA_FILENAME),
            "version": _packaged_schema_version(),
        },
        "session_report_schema": {
            "path": os.path.join(clients_dir, SESSION_REPORT_SCHEMA_FILENAME),
            "version": _packaged_schema_version(SESSION_REPORT_SCHEMA_FILENAME,
                                                "session report schema"),
        },
        "gate_helper": {
            "path": gate_wheel_path(install_dir, version),
            "version": version,
        },
    }
    if server_config:
        document["server_config"] = server_config
    return document


def _serialize(manifest_dict: dict) -> str:
    """The single, deterministic on-disk serialization of a manifest — so a
    read-compare on a second run byte-matches a fresh build (idempotency)."""
    return json.dumps(manifest_dict, indent=2, sort_keys=True) + "\n"


def write_manifest(target_dir: str, manifest_dict: dict) -> str:
    """Write `crucible-clients.json` into `target_dir` (OVERWRITE, single JSON
    document — never append) and return the written path."""
    path = os.path.join(target_dir, MANIFEST_FILENAME)
    Path(path).write_text(_serialize(manifest_dict), encoding="utf-8")
    return path


def run_manifest_stage(target_dir: str, force: bool = False,
                       server_config: dict | None = None) -> dict:
    """The default `manifest` stage runner: lay the operator's configuration
    down, then (re)write the discovery manifest that declares it.

    The laydown happens HERE, inside the stage that publishes it, for the same
    reason `[fleet]` precedes `[manifest]`: a manifest may only publish paths
    that already exist, and the two artifacts this stage owns both sit directly
    at `<target-dir>`. The stage ordering is therefore unchanged (CR-CRU-131
    §S1c).

    `converged` is False when either artifact is freshly written (no prior
    file, or a changed document) and True only when the configuration was
    already there AND an identical manifest already sits on disk — the AC's
    "re-running converges (no duplicate installs)" signal.

    CR-CRU-138 §S2 — the SERVER's operator-editable configuration is laid down
    HERE too, for the same reason the client's is: this is the stage that owns
    configuration lay-down and the one that publishes what was written. It
    lands beside the server's own database rather than under `target_dir`, so
    `server_config` arrives as a PLAN computed by the caller
    (`install.server_config_plan()` — `{"path", "source", "reason"}`); this
    module never resolves the server's store itself, which is what keeps it
    free of an import back into `install`. A plan with no `source` means no
    server is provisioned on this machine: nothing is written, nothing is
    declared, and the stage REPORTS the reason as `server_config` in its
    result so the install output states it. A missing plan (an older caller,
    or a stage double) leaves the behaviour exactly as it was.

    CR-CRU-139 §S1a — the plan may also carry the RESOLVED `listener`, which
    this stage writes into BOTH files it lays down: the port into the server's
    `[server]` table and the same value's URL into the client's `[client]`
    one, so one install's two files cannot disagree about which board this
    machine talks to. Only a file this call actually LAID DOWN is written to:
    `lay_down_config` never overwrites, and a configured listener is never
    renumbered by a re-install.

    Every file it authored is RECORDED (`record_configs`), because the write
    above makes an installed file differ from its template forever: without the
    recording the install's own value would be indistinguishable from an
    operator's edit, and `uninstall --purge` would take the retention branch on
    every machine that ever probed a port.

    A file that already EXISTS is filled in rather than laid down: a server
    file naming no `[server] port` gains the listener's port, and an install
    file declaring no `[client] url` gains the board url, built from the port
    the server file names after that step (a freshly laid install file takes
    its url by the same rule). Only an absent key is filled
    (`fill_absent_setting`); a value already set is never changed. Each fill
    is reported under `filled`, each file the fill could not safely touch
    under `notFilled`, a fill makes the stage `converged: False`, and a filled
    file is re-recorded only when its bytes before the fill were the ones the
    install record holds for it. Anything else is the operator's.

    Whatever the plan, the install file is judged as the stage LEAVES it: one
    that declares no non-empty `[client] url` (no listener, a refused fill, an
    empty value, a file that does not parse) is named, by its absolute path
    and the key, under `boardUndeclared`, because a client with no board
    declared refuses rather than guess one.
    """
    listener = (server_config or {}).get("listener")
    authored: dict = {}
    fills = _Fills(recorded_config_digests(target_dir), authored)
    client_config = operator_config_path(target_dir)
    laid_client = lay_down_operator_config(target_dir)
    wrote_config = laid_client
    server_report: dict | None = None
    if server_config is not None:
        server_report, laid_server = _server_config_step(
            server_config, listener, fills, authored)
        wrote_config = wrote_config or laid_server
    if laid_client:
        if listener:
            apply_setting(client_config, CLIENT_TABLE, CLIENT_URL_KEY,
                          _client_url(server_config or {}, server_report,
                                      listener),
                          block=_CLIENT_TABLE_BLOCK)
        authored[client_config] = Path(client_config).read_bytes()
    elif listener:
        fills.fill(client_config, CLIENT_TABLE, CLIENT_URL_KEY,
                   _client_url(server_config or {}, server_report, listener),
                   block=_CLIENT_TABLE_BLOCK)
    if fills.filled:
        wrote_config = True
    record_configs(target_dir, authored)
    manifest = build_manifest(
        target_dir,
        server_config=server_report["path"] if server_report else None)
    path = os.path.join(target_dir, MANIFEST_FILENAME)
    fresh = _serialize(manifest)
    converged = (
        not force
        and not wrote_config
        and os.path.exists(path)
        and Path(path).read_text(encoding="utf-8") == fresh
    )
    write_manifest(target_dir, manifest)
    result = {"path": path, "converged": converged}
    if server_report is not None:
        result["server_config"] = server_report
    if fills.filled:
        result["filled"] = fills.filled
    if fills.not_filled:
        result["notFilled"] = fills.not_filled
    if not _declares_board(client_config):
        result["boardUndeclared"] = {
            "path": os.path.abspath(client_config),
            "key": fill_key_label(CLIENT_TABLE, CLIENT_URL_KEY)}
    return result


def _declares_board(path: str) -> bool:
    """Whether the install file at `path`, as the stage leaves it, declares a
    non-empty string `[client] url`, judged stripped as the client judges it
    (a whitespace-only url declares none). A file that is missing, unreadable
    or does not parse declares none: a client resolving through it would find
    no board, so the stage says so (`boardUndeclared`)."""
    try:
        _ok, _present, url = _declared(_parsed(Path(path).read_bytes()),
                                       CLIENT_TABLE, CLIENT_URL_KEY)
    except (OSError, ValueError):
        return False
    return isinstance(url, str) and bool(url.strip())


def _server_config_step(server_config: dict, listener: dict | None,
                        fills: _Fills, authored: dict) -> tuple[dict, bool]:
    """Lay the server's file down or fill it in, as `run_manifest_stage`'s
    plan says; answer the stage's `server_config` report and whether the file
    was freshly laid down.

    A plan with no `source` writes nothing and reports its reason. A file this
    call lays down gets the listener's port and is recorded in `authored`; a
    file that already exists has only an absent port filled, through `fills`.
    """
    source = server_config.get("source")
    if not source:
        return {"path": None, "reason": server_config.get("reason")}, False
    written = server_config["path"]
    laid = lay_down_config(source, written)
    if laid:
        if listener:
            apply_setting(written, SERVER_TABLE, SERVER_PORT_KEY,
                          listener["port"])
        authored[written] = Path(written).read_bytes()
    elif listener:
        fills.fill(written, SERVER_TABLE, SERVER_PORT_KEY, listener["port"])
    return {"path": written, "reason": None}, laid


class _Fills:
    """What one `[manifest]` run filled in and refused to, and the record of
    each filled file that was the install's own."""

    def __init__(self, recorded: dict, authored: dict) -> None:
        self.recorded = recorded
        self.authored = authored
        self.filled: list[dict] = []
        self.not_filled: list[dict] = []

    def fill(self, path: str, table: str, key: str, value,
             block: str = "") -> None:
        outcome, detail = fill_absent_setting(path, table, key, value, block)
        label = fill_key_label(table, key)
        if outcome == "notFilled":
            self.not_filled.append({"path": path, "key": label,
                                    "reason": detail})
        elif outcome == "filled" and isinstance(detail, bytes):
            self.filled.append({"path": path, "key": label, "value": value})
            if self.recorded.get(path) == config_digest(detail):
                self.authored[path] = Path(path).read_bytes()


def _client_url(server_config: dict, server_report: dict | None,
                listener: dict) -> str:
    """The board url an install file is filled with: the port the server file
    names NOW (after its own fill, so a `serve --port` that won the race
    gives its port), else the listener's. The url is built by the plan's
    `board_url` rule, so this module never imports the installer back; a
    plan without one answers the listener's own url."""
    written = (server_report or {}).get("path")
    port = None
    if written and os.path.isfile(written):
        try:
            _ok, _present, port = _declared(
                _parsed(Path(written).read_bytes()), SERVER_TABLE,
                SERVER_PORT_KEY)
        except (OSError, ValueError):
            port = None
    board_url = server_config.get("board_url")
    if (not isinstance(port, int) or isinstance(port, bool)
            or port == listener["port"] or board_url is None):
        return listener["url"]
    return board_url(listener["host"], port)
