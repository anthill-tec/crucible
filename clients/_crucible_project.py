"""A project's own verbs the client fleet shares, and the project key and the
`.env` reader and writer beside them.

The `project-meta` verb reads and writes a project's metadata map. The
project key is derived from the project's token (`project_key_for_token`), and
`read_env_project_key` / `write_env_project_key` are the one reader and the
one writer of a project's `.env` key line. The flags a CR's declared facts
are given by (`cr-plan --goal`, `--corrects`, `--acs`, `--withdraw` and
`cr-close --late-spec-edits`) are declared here too, once for the fleet.

The `activity` verb reads back what those facts, the plans, the sessions and
the orchestrator events add up to: the indices of one scope (a CR, a wave of a
release, or a release) and the scope's spend, whole, by part and, with `--by`,
grouped by role, harness, provider or model, from the board's
`GET …/analytics/activity`. The envelope carries the board's read under the
board's own names, every figure as the board gave it; a figure the board
leaves out because it is unknown is written as null under its own name, never
as 0, and a cost whose billing nobody said keeps `notional` null, never false.
The per-CR lists are cut at the project's `roadmap_list_rows` unless `--full`,
and `totalCount` always states how many CRs the scope holds.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, eagerly, under a name derived from its own
(`f"{__name__}_project"`), so each client's core instance gets a project
module of its own, and re-exports every name it defines: a client reaches
`_axi().cmd_project_meta`, `_axi().add_project_meta_args`,
`_axi().cmd_activity` and `_axi().add_activity_verb`. Once loaded,
the core binds `_core` to a live view of its own namespace, and every core
name this module uses (the status emitter, the server-failure readers, the
`--format` flag) is read through that view at call time, so a test that
patches a core name reaches the code here. A call between two functions of
this module resolves here.

It imports only the standard library.
"""

import argparse
import os
import pathlib
import re
import shlex
import tempfile
import typing
import urllib.parse
import uuid

#: The core this module is bound to: a live view of `_crucible_axi.py`'s
#: namespace, set by the core's loader once this module has run. Every core
#: name is read through it at call time, never copied.
_core: typing.Any = None


# ── `project-meta`: a project's metadata map, read and written ──────────────

PROJECT_META_VERB = "project-meta"


def project_metadata_path(project_key):
    """`…/projects/<key>/metadata`, the one route the verb reads (GET)
    and writes (PATCH)."""
    return f"/api/v2/projects/{project_key}/metadata"


def parse_meta_set(raw):
    """The argparse `type=` for one `--set K=V` (PURE): split on the
    FIRST `=`, so a value may itself hold `=` and commas. A value with no `=`,
    or an empty key, is refused HERE — by argument parsing, before any request
    — rather than sent for the server to refuse."""
    key, sep, value = raw.partition("=")
    if not sep:
        raise argparse.ArgumentTypeError(
            f"--set {raw!r} has no '=': write it as KEY=VALUE")
    if not key:
        raise argparse.ArgumentTypeError(
            f"--set {raw!r} has an empty key before the '=': write it as KEY=VALUE")
    return key, value


#: The `project-meta` verb's help, which every client passes to `add_parser`.
PROJECT_META_HELP = (
    "A project's metadata map (a copy of its .env facts). "
    "Readable by anything that reaches the board: "
    "non-secret facts only. No flags reads it; "
    "--set KEY=VALUE / --unset KEY write it (requires "
    "--agent); --format json writes one JSON object.")

#: The `project-meta` `--agent` help, which every client passes to its flag.
PROJECT_META_AGENT_HELP = (
    "Registered agent id — required only for a write "
    "(--set/--unset), which posts as a live registered "
    "ORCHESTRATOR caller; a read (no --set/--unset) needs "
    "none. An unregistered id is refused by the server (409).")


def add_project_meta_args(parser):
    """The `--set`/`--unset`/`--format` flags of `project-meta`,
    registered here so no client can drift into a flag surface of its own.
    Each client adds its own `--agent` and project-dir flags, as for every
    other verb."""
    parser.add_argument(
        "--set", dest="meta_set", action="append", type=parse_meta_set,
        default=None, metavar="KEY=VALUE",
        help="Set one key (split on the FIRST '='); repeatable. A write: "
             "requires --agent.")
    parser.add_argument(
        "--unset", dest="meta_unset", action="append", default=None,
        metavar="KEY",
        help="Remove one key; repeatable. A write: requires --agent.")
    _core.add_status_format_arg(parser)


def project_meta_refusal_fields(resp, base_url):
    """The result fields of a refused or failed `project-meta` request
    (PURE): the server's own `help[]` carried verbatim (whether the transport
    handed back the parsed body or flattened it into `error`), the server's
    error as the detail, and the reachability step when the call never
    landed."""
    resp = resp or {}
    parsed = _core.server_failure_body(resp) or {}
    steps = resp.get("help")
    if isinstance(steps, list) and steps:
        help_steps = [str(s) for s in steps]
    else:
        help_steps = (_core.server_failure_help(resp)
                      or [(f"check the Crucible server is running / reachable "
                           f"at {base_url}"), PROJECT_META_VERB])
    return {"error": parsed.get("error") or resp.get("error"),
            "help": help_steps}


def cmd_project_meta(args, project_dir, ops):
    """A project's metadata map (a copy of its .env facts).

    With no `--set`/`--unset` it READS: exactly one `GET …/metadata`, no
    `--agent`. With any, it WRITES: the identity is resolved FIRST (a hard stop
    precedes any request), then exactly one `PATCH …/metadata` carrying
    `{agentId, set, unset}`; the envelope adds the server's `changed`. Unlike
    `status`/`landings`, a refused or failed request never degrades: it is
    ok:false with the server's `help[]` and a non-zero exit. `--format` picks
    the encoding exactly as for `status`."""
    emit = _core._status_emitter(args, ops)
    pairs = getattr(args, "meta_set", None) or []
    unset = list(getattr(args, "meta_unset", None) or [])
    write = bool(pairs or unset)
    agent_id = ops.agent_id(args) if write else None
    path = project_metadata_path(ops.project_key(project_dir))
    if write:
        body = {"agentId": agent_id}
        if pairs:
            body["set"] = dict(pairs)
        if unset:
            body["unset"] = unset
        resp = ops.patch(path, body) or {}
    else:
        resp = ops.get(path) or {}
    context = ops.context(project_dir, agent_id=agent_id)
    if not resp.get("ok"):
        fields = project_meta_refusal_fields(resp, ops.base_url)
        emit(PROJECT_META_VERB, False, fields, context, [],
             f"project-meta: ok=False error={fields['error']}")
        return 1
    metadata = resp.get("metadata") or {}
    fields = {"metadata": metadata}
    if write:
        fields["changed"] = bool(resp.get("changed", False))
    fields["help"] = [PROJECT_META_VERB]
    emit(PROJECT_META_VERB, True, fields, context, [],
         f"project-meta: ok=True keys={len(metadata)}"
         + (f" changed={fields['changed']}" if write else ""))
    return 0


# ── The project key, and the `.env` reader and writer ───────────────────────

#: The fixed namespace a project's key is derived under. A constant, never
#: drawn at import, so a token gives the same key in every process.
PROJECT_KEY_NAMESPACE = uuid.UUID("5c7e2a91-3d4b-4f86-a0e2-9b1d6c8f4a37")

#: The `.env` variable a project's key is held in.
_ENV_KEY_NAME = "CRUCIBLE_PROJECT_KEY"


def project_key_for_token(token):
    """The project key a token names (PURE): the uuid5 of `token` under
    `PROJECT_KEY_NAMESPACE`, in its canonical text. Equal tokens give equal
    keys, so the board's own key idempotence returns the same project."""
    return str(uuid.uuid5(PROJECT_KEY_NAMESPACE, token))


def _env_path(root):
    return pathlib.Path(root) / ".env"


def _key_line_value(line):
    """The value of `line` when it is a key line, else None. `line` is one
    line's text, its `\\r` already dropped. A key line's stripped text does
    not start with `#`, and its text before the first `=`, stripped, is the
    key's name; its value is the text after that `=`, stripped."""
    if line.strip().startswith("#"):
        return None
    name, sep, value = line.partition("=")
    if not sep or name.strip() != _ENV_KEY_NAME:
        return None
    return value.strip()


def _last_key_line(lines):
    """The index and value of the last key line of `lines` (split on `\\n`,
    each possibly ending in `\\r`), or `(None, None)` when there is none."""
    found = (None, None)
    for index, line in enumerate(lines):
        value = _key_line_value(line.removesuffix("\r"))
        if value is not None:
            found = (index, value)
    return found


def read_env_project_key(root):
    """The project key `<root>/.env` holds, or None (no file, no key line, or
    an empty value). The last key line counts; quotes are kept. Reading never
    creates or changes the file."""
    path = _env_path(root)
    if not path.is_file():
        return None
    _index, value = _last_key_line(path.read_bytes().decode("utf-8").split("\n"))
    return value or None


def write_env_project_key(root, key):
    """Write `CRUCIBLE_PROJECT_KEY=<key>` into `<root>/.env`, keeping every
    other byte. Answers `"already-set"` (the file untouched) when the last key
    line holds a value, else `"written"`.

    The last key line, when its value is empty, is replaced whole and keeps
    its own line ending. With no key line the line is appended with the
    file's first line ending (`\\n` when it has none), after adding that
    ending when the file does not end in one. A missing `.env` is created
    holding the line and a `\\n`. The file is written whole in one step
    (`_replace_env`)."""
    path = _env_path(root)
    line = f"{_ENV_KEY_NAME}={key}"
    if not path.is_file():
        _replace_env(path, f"{line}\n".encode())
        return "written"
    text = path.read_bytes().decode("utf-8")
    lines = text.split("\n")
    index, value = _last_key_line(lines)
    if value:
        return "already-set"
    if index is not None:
        carriage = "\r" if lines[index].endswith("\r") else ""
        lines[index] = line + carriage
        _replace_env(path, "\n".join(lines).encode())
        return "written"
    first = text.find("\n")
    ending = "\r\n" if first > 0 and text[first - 1] == "\r" else "\n"
    if text and not text.endswith("\n"):
        text += ending
    _replace_env(path, f"{text}{line}{ending}".encode())
    return "written"


def _replace_env(path, data):
    """`data` as the whole of `path`, in one step: written to a file beside
    it and moved over it, so another call reading it at the same moment
    finds the file as it was or as it is, never a part of it. An existing
    file's mode is kept; a new one takes the mode the process creates files
    with."""
    if path.is_file():
        mode = path.stat().st_mode & 0o7777
    else:
        umask = os.umask(0)
        os.umask(umask)
        mode = 0o666 & ~umask
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=".env.", suffix=".part")
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(data)
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    except BaseException:
        pathlib.Path(temporary).unlink(missing_ok=True)
        raise

# ── `project-create`: a project registers itself on the board ───────────────

PROJECT_CREATE_VERB = "project-create"

PROJECT_KEY_UNKNOWN_CODE = "project-key-unknown"
PROJECT_KEY_ARCHIVED_CODE = "project-key-archived"
PROJECT_KEY_MALFORMED_CODE = "project-key-malformed"
# pi-lens-ignore: S105 — a refusal code, not a secret
PROJECT_TOKEN_MISMATCH_CODE = "project-token-mismatch"
PROJECT_ARCHIVED_CODE = "project-archived"
AGENT_ROLE_CONFLICT_CODE = "agent-role-conflict"
ARGUMENT_REFUSED_CODE = "argument-refused"

_TOKEN_RE = re.compile(r"[a-z0-9][a-z0-9-]*")
_ACRONYM_RE = re.compile(r"[A-Z][A-Z0-9]*")
_META_KEY_RE = re.compile(r"[A-Z][A-Z0-9_]*")
_UUID_RE = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)
# pi-lens-ignore: S105 — a metadata key's name, not a secret
_TOKEN_META_KEY = "PROJECT_TOKEN"
_ACRONYM_META_KEY = "PROJECT_ACRONYM"
_ORCHESTRATOR = "ORCHESTRATOR"

#: The next move a refusal of the verb's own arguments names.
_USAGE_STEP = (f"{PROJECT_CREATE_VERB} --project-dir <root> --name <display name> "
               "--token <token> --agent <id>")

class _Stopped(Exception):
    """`project-create` stopped short: `code` names the refusal (None for a
    request the board refused or never answered), `detail` is the envelope's
    `error` and `help` its next steps."""

    def __init__(self, code, detail, help_steps):
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.help = list(help_steps)

def add_project_create_args(parser):
    """The flags of `project-create`, registered here so the six clients
    cannot drift into six flag surfaces. `--agent` is not argparse-required:
    the fleet's identity hard stop answers its absence."""
    parser.add_argument(
        "--project-dir", dest="project_dir", required=True,
        help="The project's root: the directory whose .env holds (or will "
             "hold) its key. Required; never resolved from the cwd or git.")
    parser.add_argument("--name", help="The project's display name on the board.")
    parser.add_argument(
        "--token",
        help="The project's token (lowercase letters, digits and '-'); its "
             "key is derived from it, so a re-run finds the same project.")
    parser.add_argument(
        "--agent",
        help="Agent id — REQUIRED: registered as the project's ORCHESTRATOR "
             "to seed its metadata.")
    parser.add_argument(
        "--acronym", help="The project's acronym (uppercase), seeded as "
                          "PROJECT_ACRONYM.")
    parser.add_argument(
        "--type", dest="project_type", choices=("backend", "frontend"),
        default="backend", help="The project's type (default: backend).")
    parser.add_argument(
        "--set", dest="meta_set", action="append", type=parse_meta_set,
        default=None, metavar="KEY=VALUE",
        help="Seed one more metadata key (split on the FIRST '='); repeatable.")
    parser.add_argument(
        "--write-env", dest="write_env", action="store_true",
        help="Write the key into <root>/.env when its key line is empty or "
             "missing; a key already set is never replaced.")

def cmd_project_create(args, project_dir, ops):
    """Create this project on the board, or find it, by its token, then
    register `--agent` as its ORCHESTRATOR and seed its metadata.

    The order is fixed: the arguments and `.env` are refused before any
    request; a UUID key in `.env` is used when the board knows it and it
    stores no other token, else the
    token's key is created (an archived one refused); the agent is registered
    unless it is on the project under another role or bound to a cycle; one
    metadata PATCH seeds the token, the acronym and each `--set`; and
    `--write-env` writes the key last. The key is never read through
    `ops.project_key` or `ops.context`, so no request carries an empty key.

    A refusal or a failure is `ok: false` with exit 1. One after the project
    is settled still carries its key and still honours `--write-env`, unless
    it is the role conflict, which writes nothing."""
    agent_id = ops.agent_id(args)
    root = str(project_dir)
    fields = {"projectKey": None, "created": False, "source": None,
              "name": None, "metadata": None, "envWritten": "not-asked"}
    try:
        key = _settle_project(args, root, ops, fields)
    except _Stopped as stop:
        return _emit_project_create(ops, fields, agent_id, stop)
    try:
        _seed_project(args, root, key, agent_id, ops, fields)
    except _Stopped as stop:
        if stop.code != AGENT_ROLE_CONFLICT_CODE:
            fields["envWritten"] = _env_written(args, root, key)
        return _emit_project_create(ops, fields, agent_id, stop)
    fields["envWritten"] = _env_written(args, root, key)
    return _emit_project_create(ops, fields, agent_id, again=_with_write_env(args, root))


def _with_write_env(args, root):
    """The same call with `--write-env`, its values as given, when this one
    did not ask for the `.env`: until the key is in it, no other call finds
    the project."""
    if args.write_env:
        return None
    option = _core._NEXT.shell_option
    given = [option("--project-dir", root)] + [
        option(flag, value) if value else f"{flag} <{flag[2:]}>"
        for flag, value in (("--name", args.name), ("--token", args.token),
                            ("--agent", args.agent))]
    return (f"{PROJECT_CREATE_VERB} {' '.join(given)} --write-env — the same call, "
            f"its key written to .env")

def _settle_project(args, root, ops, fields):
    """Refuse the arguments, then find the project by the `.env` key or
    create it by the token's. Answers the key; raises `_Stopped`."""
    _refuse_arguments(args, root)
    # Bound first: the board resolves at the first request, so it is this project's.
    _core.bind_project_dir(root)
    env_key = read_env_project_key(root)
    if env_key is not None and not _UUID_RE.fullmatch(env_key):
        raise _Stopped(
            PROJECT_KEY_MALFORMED_CODE,
            f"{root}/.env holds CRUCIBLE_PROJECT_KEY={env_key}, which is not "
            "a UUID; project-create never replaces a key already set",
            [("write the project's UUID key into .env, or empty its "
              "CRUCIBLE_PROJECT_KEY line to create the token's project")])
    if env_key is not None:
        fields.update(projectKey=env_key, source="env")
        _find_by_env_key(env_key, args.token, ops)
        return env_key
    key = project_key_for_token(args.token)
    fields.update(projectKey=key, source="token")
    _create_by_token(args, root, key, ops, fields)
    return key

def _refuse_arguments(args, root):
    """The refusals that precede any request: the root, the name, the
    token, the acronym and each `--set` key."""
    acronym = args.acronym
    if not pathlib.Path(root).is_dir():
        _refuse_usage(f"--project-dir {root} is not a directory")
    if not args.name:
        _refuse_usage("--name is empty: the project needs a display name")
    if not _TOKEN_RE.fullmatch(args.token or ""):
        _refuse_usage(f"--token {args.token!r} is not lowercase letters, digits "
                      "and '-', starting with a letter or digit")
    if acronym is not None and not _ACRONYM_RE.fullmatch(acronym):
        _refuse_usage(f"--acronym {acronym!r} is not an uppercase letter "
                      "followed by uppercase letters or digits")
    for meta_key, value in args.meta_set or []:
        if not _META_KEY_RE.fullmatch(meta_key):
            _refuse_usage(f"--set key {meta_key!r} is not an environment-variable "
                          "name (uppercase letters, digits and '_')")
        if meta_key == _ENV_KEY_NAME:
            _refuse_usage(f"--set {_ENV_KEY_NAME} is refused: the key is the "
                          "board's, never seeded")
        if meta_key == _TOKEN_META_KEY and value != args.token:
            _refuse_usage(f"--set {_TOKEN_META_KEY}={value} differs from --token "
                          f"{args.token}")
        if (meta_key == _ACRONYM_META_KEY and acronym is not None
                and value != acronym):
            _refuse_usage(f"--set {_ACRONYM_META_KEY}={value} differs from "
                          f"--acronym {acronym}")

def _refuse_usage(detail):
    raise _Stopped(ARGUMENT_REFUSED_CODE, detail, [_USAGE_STEP])

def _find_by_env_key(key, token, ops):
    """The `.env` key's project, read by its metadata: known, or refused as
    unknown or archived, or as storing a token other than `token` (an empty
    stored token is none)."""
    resp = ops.get(project_metadata_path(key)) or {}
    if resp.get("ok"):
        stored = (resp.get("metadata") or {}).get(_TOKEN_META_KEY)
        if stored and stored != token:
            raise _Stopped(
                PROJECT_TOKEN_MISMATCH_CODE,
                f"the project under the key {key} that .env holds stores "
                f"{_TOKEN_META_KEY} {stored}, not --token {token}; "
                "project-create never replaces a project's token",
                [(f"re-run with --token {stored}, the project's own, or empty "
                  ".env's CRUCIBLE_PROJECT_KEY line to create the token's "
                  "project")])
        return
    error = str((_core.server_failure_body(resp) or {}).get("error") or "")
    if error.startswith("unknown project:"):
        raise _Stopped(
            PROJECT_KEY_UNKNOWN_CODE,
            f"the board at {_core.resolve_base_url()} holds no project under "
            f"the key {key} that .env holds; project-create never replaces a "
            "key already set",
            [("write the key of a project the board holds into .env, or "
              "empty its CRUCIBLE_PROJECT_KEY line to create the token's "
              "project")])
    if error.startswith("project is archived:"):
        raise _Stopped(
            PROJECT_KEY_ARCHIVED_CODE,
            f"the project under the key {key} that .env holds is archived",
            _board_failure(resp).help)
    raise _board_failure(resp)

def _create_by_token(args, root, key, ops, fields):
    """Create the token's project, unless an archived project holds its key.
    `created` is the board's `changed`, and `name` its stored name."""
    listed = ops.get("/api/v2/projects?archived=true") or {}
    if not listed.get("ok"):
        raise _board_failure(listed)
    if any(p.get("key") == key for p in listed.get("projects") or []):
        raise _Stopped(
            PROJECT_ARCHIVED_CODE,
            f"the token's project, key {key}, is archived on the board",
            [(f"unarchive the project {key} on the board, which no client "
              f"command does, then re-run {PROJECT_CREATE_VERB}")])
    resp = ops.post("/api/v2/projects", {
        "key": key, "name": args.name, "type": args.project_type,
        "sutRoot": root}) or {}
    if not resp.get("ok"):
        raise _board_failure(resp)
    fields["created"] = bool(resp.get("changed"))
    fields["name"] = (resp.get("project") or {}).get("name")

def _seed_project(args, root, key, agent_id, ops, fields):
    """Register `agent_id` as the project's ORCHESTRATOR, unless it is there
    under another role or bound to a cycle, then send the one metadata
    PATCH. `metadata` is the board's map after it."""
    listed = ops.get(f"/api/v2/agents?project={key}") or {}
    if not listed.get("ok"):
        raise _board_failure(listed)
    for row in listed.get("agents") or []:
        if row.get("agentId") == agent_id:
            _refuse_role_conflict(agent_id, row)
    resp = ops.post("/api/v2/agents/register", {
        "agentId": agent_id, "projectKey": key, "status": "online",
        "message": "Registering the project", "role": _ORCHESTRATOR,
        "identity": {"displayName": agent_id, "source": "claude-md",
                     "repoPath": root}}) or {}
    if not resp.get("ok"):
        raise _board_failure(resp)
    seed = {_TOKEN_META_KEY: args.token}
    if args.acronym is not None:
        seed[_ACRONYM_META_KEY] = args.acronym
    seed.update(args.meta_set or [])
    resp = ops.patch(project_metadata_path(key),
                     {"agentId": agent_id, "set": seed}) or {}
    if not resp.get("ok"):
        raise _board_failure(resp)
    fields["metadata"] = resp.get("metadata") or {}

def _refuse_role_conflict(agent_id, row):
    """Refuse an agent already on the project under another role, with no
    role (a historical row), or bound to a cycle, naming its role and its
    cycle."""
    role = row.get("role")
    cycle = row.get("boundCycleId")
    if role == _ORCHESTRATOR and cycle is None:
        return
    held = f"under role {role}" if role else "with no role"
    if cycle is not None:
        held = f"{held}, bound to cycle {cycle}"
    raise _Stopped(
        AGENT_ROLE_CONFLICT_CODE,
        f"agent {agent_id} is already on this project {held}; it is not "
        "re-registered as ORCHESTRATOR, and nothing is changed",
        [("re-run with an --agent that is not on the project, or with this "
          "agent once its registration has ended")])

def _board_failure(resp):
    """The `_Stopped` of a request the board refused or never answered: its
    own error and help, or the reachability step."""
    parsed = _core.server_failure_body(resp) or {}
    steps = resp.get("help")
    if isinstance(steps, list) and steps:
        help_steps = [str(s) for s in steps]
    else:
        help_steps = (_core.server_failure_help(resp)
                      or [(f"check the Crucible server is running / reachable "
                           f"at {_core.resolve_base_url()}"), PROJECT_CREATE_VERB])
    return _Stopped(None, parsed.get("error") or resp.get("error")
                    or "the board refused the request", help_steps)

def _env_written(args, root, key):
    """`--write-env`'s outcome: the writer's answer, or `not-asked`."""
    if not args.write_env:
        return "not-asked"
    return write_env_project_key(root, key)

def _emit_project_create(ops, fields, agent_id, stop=None, again=None):
    """Emit the verb's envelope and answer its exit code. The context is
    built from the key once one is known, and is empty before. A success
    offers `again` first, when given."""
    key = fields["projectKey"]
    context = _core.axi_context(key, agent_id=agent_id) if key else {}
    ok = stop is None
    result = dict(fields)
    warnings = []
    if stop is None:
        result["help"] = ([again] if again else []) + list(_core.HELP_STEPS[PROJECT_CREATE_VERB])
    else:
        result["error"] = stop.detail
        result["help"] = stop.help
        if stop.code:
            warnings.append({"code": stop.code, "detail": stop.detail})
    ops.emit(PROJECT_CREATE_VERB, ok, result, context, warnings,
             f"{PROJECT_CREATE_VERB}: ok={ok} key={key} created={fields['created']}")
    return 0 if ok else 1


# ── A CR's declared facts: `cr-plan`'s and `cr-close`'s shared flags ────────

#: The facts `cr-plan` declares beside a CR's release and wave, in the order
#: a body and an offered command carry them.
CR_DECLARATIONS = ("goal", "corrects", "acs")


def _count(flag):
    """An argparse `type` for `flag`: a whole number of 0 or more."""
    def parse(raw):
        text = str(raw).strip()
        if not text.isdigit():
            raise argparse.ArgumentTypeError(
                f"{flag} takes a whole number of 0 or more, not {raw!r}")
        return int(text)
    return parse


def _withdrawn_names(raw):
    """`--withdraw`'s value as the list of facts it names, refusing a name
    that is not one of `CR_DECLARATIONS`."""
    names = [n.strip() for n in str(raw).split(",") if n.strip()]
    unknown = [n for n in names if n not in CR_DECLARATIONS]
    if unknown or not names:
        raise argparse.ArgumentTypeError(
            f"cannot withdraw {', '.join(unknown) or repr(raw)}: name any of "
            f"{', '.join(CR_DECLARATIONS)}")
    return names


def add_cr_declaration_args(parser):
    """Declare `cr-plan`'s `--goal`, `--corrects`, `--acs` and `--withdraw`."""
    parser.add_argument(
        "--goal", help="The goal this CR serves: the project's own id, sent as "
                       "given. Not given, the stored goal stays.")
    parser.add_argument(
        "--corrects", metavar="CR[,CR…]",
        help="The CRs this CR corrects, comma-separated. A CR the board does "
             "not hold is accepted with a warning. A value naming no CR is "
             "refused; --withdraw corrects withdraws the list. Not given, "
             "the stored list stays.")
    parser.add_argument(
        "--acs", type=_count("--acs"), metavar="N",
        help="The number of acceptance criteria the user approved, a whole "
             "number of 0 or more. Not given, the stored count stays.")
    parser.add_argument(
        "--withdraw", type=_withdrawn_names, metavar="FACT[,FACT…]",
        help="Withdraw any of goal, corrects and acs, comma-separated: each "
             "reads undeclared again. A fact cannot be given and withdrawn "
             "at once.")


def add_late_spec_edits_arg(parser):
    """Declare `cr-close`'s `--late-spec-edits`."""
    parser.add_argument(
        "--late-spec-edits", type=_count("--late-spec-edits"), metavar="N",
        help="The commits that changed the CR's spec after its branch was "
             "cut, the close-out's own edit left out; recorded on the plan. "
             "Not given, it reads unknown; 0 means none.")


def cr_declarations(args):
    """`(fields, error)`: the declared facts a `cr-plan` body carries (a
    withdrawn one as None, one not given absent), or the usage error naming
    a fact both given and withdrawn, or a `--corrects` that names no CR."""
    withdrawn = getattr(args, "withdraw", None) or []
    fields = {}
    for name in CR_DECLARATIONS:
        value = getattr(args, name, None)
        if value is not None and name in withdrawn:
            return {}, f"--{name} is both given and withdrawn: drop one"
        if name in withdrawn:
            fields[name] = None
        elif value is not None:
            fields[name] = (_core.parse_crs(value) if name == "corrects"
                            else value)
            if name == "corrects" and not fields[name]:
                return {}, (f"--corrects {value!r} names no CR: name one or "
                             f"more, or withdraw it with --withdraw corrects")
    return fields, None


def cr_declaration_flags(args):
    """The declarations given, as the flags of an offered `cr-plan`."""
    words = [f"--{name} {shlex.quote(str(getattr(args, name)))}"
             for name in CR_DECLARATIONS if getattr(args, name, None) is not None]
    withdrawn = getattr(args, "withdraw", None)
    if withdrawn:
        words.append(f"--withdraw {','.join(withdrawn)}")
    return "".join(f" {w}" for w in words)


def carry_late_spec_edits(steps, args):
    """`steps` with each offered `cr-close` command carrying the close's
    `--late-spec-edits`, when it was given."""
    count = getattr(args, "late_spec_edits", None)
    if count is None:
        return steps
    return [f"{s} --late-spec-edits {count}" if "cr-close --" in s else s
            for s in steps]


# ── `activity`: the indices of one scope, and its spend, read back ──────────

ACTIVITY_VERB = "activity"

#: The four groupings `--by` takes, exactly as the board names them.
ACTIVITY_GROUPINGS = ("role", "harness", "provider", "model")

#: The form a usage refusal names.
ACTIVITY_USAGE = ("activity --cr <cr> | --release <r> [--wave <w>] "
                  "[--by role|harness|provider|model] [--full] [--format toon|json]")

ACTIVITY_HELP = (
    "The indices of one scope, read as a judgement's inputs, never a score "
    "(GET …/analytics/activity): ACs delivered, first-pass yield, repair "
    "rate, spend per accepted AC, events per CR, points against ACs and work "
    "by goal, each with how many of the scope's CRs it rests on, and the "
    "scope's spend whole and by build, check, rework and outside any cycle. "
    "Give --cr <cr>, or --release <r> with or without --wave <w>; --by groups "
    "the spend by role, harness, provider or model. Read-only: no --agent.")

#: The names the board's read is carried under; `ok` is the envelope's own.
_ACTIVITY_READ_SKIPPED = ("ok", "help", "warnings")

#: Where the CRs, releases and waves the board holds are listed.
_ACTIVITY_HELD_HELP = "queue --fields release — lists every CR the board holds, by release and wave"


def add_activity_verb(sub, func, *, parents=(), add_args=()):
    """Register the `activity` subparser on `sub`, once for the fleet.

    The `add_cr_depends_verb` shape: one delegator, a client's shared parent
    parsers, and its read-verb arg adders (its project-dir argument). A read
    verb, so it takes no --agent.

    `--cr`, `--release` and `--wave` are plain strings here: a missing scope,
    two scopes at once, a wave without its release and an empty value are
    refused by the verb's own envelope (exit 2), before anything is sent."""
    av = sub.add_parser(ACTIVITY_VERB, parents=list(parents), help=ACTIVITY_HELP)
    av.add_argument("--cr", help="The scope is this one CR. Never beside --release or --wave.")
    av.add_argument("--release",
                    help="The scope is this release, or with --wave one wave of it.")
    av.add_argument("--wave", help="The scope is this wave of --release (needs --release).")
    av.add_argument("--by", choices=ACTIVITY_GROUPINGS,
                    help="Group the scope's spend by role, harness, provider or model: "
                         "the sessions, tokens, costs and unpriced sessions of all the "
                         "scope's work, and beside them the tokens and costs per accepted "
                         "AC of the merged CRs' work alone, with its unpriced sessions "
                         "(perAcUnpriced).")
    av.add_argument("--full", action="store_true",
                    help="Keep every CR of the per-CR lists; by default each is cut at the "
                         "project's roadmap_list_rows limit (totalCount always states the "
                         "scope's CRs).")
    _core.add_status_format_arg(av)
    for adder in add_args:
        adder(av)
    av.set_defaults(func=func)


def activity_scope(args):
    """(PURE) The one scope `activity` was given, as `(query, label)`, the
    query in the order `cr`, `release`, `wave`, `by` — or `(None, error)`
    naming the flag when a value is empty, `--cr` is beside `--release` or
    `--wave`, `--wave` has no `--release`, or no scope is given."""
    given = {name: getattr(args, name, None) for name in ("cr", "release", "wave", "by")}
    for name, value in given.items():
        if value is not None and not str(value).strip():
            return None, f"--{name} is empty: {ACTIVITY_USAGE}"
    cr, release, wave = given["cr"], given["release"], given["wave"]
    if cr is not None and (release is not None or wave is not None):
        return None, (f"--cr is one scope on its own, never beside --release or --wave: "
                      f"{ACTIVITY_USAGE}")
    if wave is not None and release is None:
        return None, f"--wave needs --release: a wave is named within its release: {ACTIVITY_USAGE}"
    if cr is None and release is None:
        return None, f"a scope is required, --cr or --release: {ACTIVITY_USAGE}"
    query = {name: value for name, value in given.items() if value is not None}
    if cr is not None:
        label = f"CR {cr}"
    elif wave is not None:
        label = f"wave {wave} of release {release}"
    else:
        label = f"release {release}"
    return query, label


def _null_where_absent(holder, names):
    """Write each of `names` that `holder` lacks as null: unknown, said so."""
    if isinstance(holder, dict):
        for name in names:
            holder.setdefault(name, None)


def _null_unsaid_billing(costs):
    """Each cost of `costs` that does not say whether it is notional says
    null: its billing is unknown, never billed."""
    for cost in costs if isinstance(costs, list) else []:
        _null_where_absent(cost, ("notional",))


def _null_unknown_sum(spend):
    """A spend's unknown tokens and unsaid billings, written as null."""
    _null_where_absent(spend, ("tokens",))
    if isinstance(spend, dict):
        _null_unsaid_billing(spend.get("costs"))


def _null_unknown_per_ac(per_ac):
    """A figure per accepted AC: its unknown tokens and unsaid billings, as null."""
    _null_where_absent(per_ac, ("tokensPerAc",))
    if isinstance(per_ac, dict):
        _null_unsaid_billing(per_ac.get("costsPerAc"))


def null_unknown_figures(read):
    """Write every figure the board's `read` leaves out as unknown as null,
    under its own name, in place: the ACs met and approved, the first-pass
    count, the repaired CRs, the events by type and the CRs with no goal (each
    left out over no CR), the accepted ACs and the tokens per AC, a row's
    points and ACs, a spend's tokens, and each cost's `notional`. A figure the
    board gave, 0 included, is kept as it is. Returns `read`."""
    indices = read.get("indices") if isinstance(read.get("indices"), dict) else {}
    _null_where_absent(indices.get("acsDelivered"), ("met", "approved"))
    _null_where_absent(indices.get("firstPassYield"), ("firstPass",))
    _null_where_absent(indices.get("repairRate"), ("repaired",))
    _null_where_absent(indices.get("eventsPerCr"), ("byType",))
    _null_where_absent(indices.get("workByGoal"), ("noGoal",))
    per_ac = indices.get("spendPerAcceptedAc")
    if isinstance(per_ac, dict):
        _null_where_absent(per_ac, ("acceptedAcs",))
        _null_unknown_per_ac(per_ac)
        _null_unsaid_billing(per_ac.get("costsPerPoint"))
        for part in (per_ac.get("parts") or {}).values():
            _null_unknown_per_ac(part)
    for row in (indices.get("pointsAgainstAcs") or {}).get("rows") or []:
        _null_where_absent(row, ("points", "acs"))
    spend = read.get("spend")
    _null_unknown_sum(spend)
    for part in ((spend or {}).get("parts") or {}).values() if isinstance(spend, dict) else ():
        _null_unknown_sum(part)
    for group in read.get("groups") or []:
        _null_unknown_sum(group)
        _null_unknown_per_ac(group)
    return read


def cut_per_cr_lists(read, full=False):
    """Cut the per-CR lists of `read` in place — `crs`, `merged`, each index's
    `leftOut`, `pointsLeftOut` and the rows of `pointsAgainstAcs` — to their first
    `roadmap_list_rows` entries, unless `full`. The scalars, `restsOn`, `of`
    and the spend are never cut. Returns `read`."""
    for key in ("crs", "merged"):
        if isinstance(read.get(key), list):
            read[key] = _core.truncate_rows(read[key], full=full)
    for index in (read.get("indices") or {}).values():
        if not isinstance(index, dict):
            continue
        for key in ("leftOut", "pointsLeftOut"):
            if isinstance(index.get(key), list):
                index[key] = _core.truncate_rows(index[key], full=full)
        if isinstance(index.get("rows"), list):
            index["rows"] = _core.truncate_rows(index["rows"], full=full)
    return read


def _activity_refusal_help(resp, base_url):
    """What helps after the board refused or never answered the read: the
    board's own help when it sent one; when it answered without one, where
    the CRs it holds are listed; when no board answered, reaching it."""
    steps = _core.server_failure_help(resp)
    if steps:
        return steps
    if _core.server_failure_body(resp) is not None:
        return [_ACTIVITY_HELD_HELP]
    return _core._board_unreachable_read_help(ACTIVITY_VERB, base_url)


def cmd_activity(args, project_dir, ops):
    """The indices of one scope, and its spend (read-only, no --agent): ONE
    read, `GET /api/v2/projects/<key>/analytics/activity?<scope>[&by=]`,
    answered as one envelope carrying the board's read under its own names,
    unknown figures null, the per-CR lists cut unless `--full`, and
    `totalCount` the scope's CRs.

    A bad or empty scope or grouping is refused before any request, exit 2.
    What the board refuses, and a board that never answers, is a refusal with
    the board's error and a help, exit 1."""
    emit = _core._status_emitter(args, ops)
    query, label = activity_scope(args)
    if query is None:
        emit(ACTIVITY_VERB, False,
             {"error": label,
              "help": ["activity --cr <cr>", "activity --release <r> --wave <w>",
                       "activity --release <r> --by model"]},
             ops.context(project_dir), [], f"{ACTIVITY_VERB}: ok=False error={label}")
        return _core.EXIT_USAGE
    path = (f"/api/v2/projects/{ops.project_key(project_dir)}/analytics/activity?"
            f"{urllib.parse.urlencode(query)}")
    resp = ops.get(path) or {}
    if not resp.get("ok"):
        error = f"could not read the indices of {label}: {resp.get('error')}"
        emit(ACTIVITY_VERB, False,
             {"error": error, "help": _activity_refusal_help(resp, ops.base_url)},
             ops.context(project_dir), [], f"{ACTIVITY_VERB}: ok=False error={error}")
        return 1
    read = {key: value for key, value in resp.items() if key not in _ACTIVITY_READ_SKIPPED}
    total = len(read.get("crs") or [])
    cut_per_cr_lists(null_unknown_figures(read), full=bool(getattr(args, "full", False)))
    scope_flags = " ".join(f"--{name} {value}" for name, value in query.items() if name != "by")
    help_steps = [f"activity {scope_flags} --by <by> — grouped by role, harness, provider "
                  "or model",
                  f"activity {scope_flags} --full — every CR of the per-CR lists"]
    emit(ACTIVITY_VERB, True,
         {**read, "totalCount": total, "help": help_steps},
         ops.context(project_dir), [],
         f"{ACTIVITY_VERB}: ok=True {label} crs={total}")
    return 0

