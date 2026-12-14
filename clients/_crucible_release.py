"""The release verbs the client fleet shares. `release-notes` drafts one
release's CHANGELOG section (Keep a Changelog) from what the board already
records — which CRs the release completed, when each landed, and their
titles. `release-remove` lists one label's release records and removes a
stray one, behind the board's run-deletion gate. `release-start` records
that a proposed release has started: its branch was cut at a commit.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, eagerly, under a name derived from its own
(`f"{__name__}_release"`), so each client's core instance gets a release
module of its own, and re-exports every name it defines: a client reaches
`_axi().cmd_release_notes` and `_axi().add_release_notes_verb`. Once loaded,
the core binds `_core` to a live view of its own namespace, and every core
name this module uses (`emit_axi`'s emitter, the history refusal, the read
paths, ...) is read through that view at call time, so a test that patches a
core name reaches the code here. A call between two functions of this module
resolves here.

It imports only the standard library.
"""

import datetime
import re
import typing

#: The core this module is bound to: a live view of `_crucible_axi.py`'s
#: namespace, set by the core's loader once this module has run. Every core
#: name is read through it at call time, never copied.
_core: typing.Any = None

RELEASE_NOTES_VERB = "release-notes"

#: The encoding only this verb offers: the section alone, ready to paste.
RELEASE_NOTES_MARKDOWN = "markdown"

#: The form a usage refusal names.
RELEASE_NOTES_USAGE = ("release-notes --release <label> [--date YYYY-MM-DD] "
                       "[--format toon|json|markdown]")

#: The one group every line goes under: the board records no CR type, so the
#: human sorts the lines into their groups.
RELEASE_NOTES_GROUP = "### Changed"

#: The history state whose ship date heads the section.
RELEASE_SHIPPED_STATE = "shipped"

#: The help a held label with nothing in History carries, as `history` gives it.
RELEASE_NOT_IN_HISTORY_HELP = "queue --fields release,seq,points,dependsOn"

_DATE_SHAPE = re.compile(r"\d{4}-\d{2}-\d{2}")

RELEASE_REMOVE_VERB = "release-remove"

#: The fields a listed release record carries, each only when the board gave it.
RELEASE_REMOVE_FIELDS = ("id", "version", "commit", "releasedAt", "packages", "timestamp")

#: Where the labels a project holds are listed, for a label with no record.
RELEASE_REMOVE_NO_RECORD_HELP = "history — lists every release label the project holds"


def add_release_notes_verb(sub, funcs, *, parents=(), add_args=()):
    """Register the `release-notes` subparser on `sub`, once for the fleet.

    The `add_run_read_verbs` shape: `funcs` maps the verb name to the
    client's own delegator, `parents` carries a client's shared parent
    parsers, and `add_args` its read-verb arg adders (its project-dir
    argument). A read verb, so it takes no --agent.

    `--release` and `--date` are plain, optional strings here: a missing or
    empty label and a date that is no calendar day are refused by the verb's
    own envelope (exit 2), never by argparse's bare usage exit."""
    rn = sub.add_parser(
        RELEASE_NOTES_VERB, parents=list(parents),
        help="Draft one release's CHANGELOG section from the board (GET "
             "…/history, …/plans?status=closed, and …/queue only when a "
             "completed CR has no titled merged plan): its dated heading, "
             "then one `### Changed` line per completed CR, in landing order. "
             "Read-only: no --agent.")
    rn.add_argument("--release",
                    help="The release label whose section to draft (required).")
    rn.add_argument("--date", metavar="YYYY-MM-DD",
                    help="The heading's date. Default: the UTC date the "
                         "release shipped, else today's UTC date.")
    rn.add_argument(
        "--format", default=_core.AXI_FORMAT_TOON,
        choices=(*_core.AXI_FORMATS, RELEASE_NOTES_MARKDOWN),
        help="Output encoding: `toon` (default) or `json` — the envelope, "
             "the section as `lines` — or `markdown`: the section alone on "
             "stdout, the human line and any warning on stderr.")
    for adder in add_args:
        adder(rn)
    rn.set_defaults(func=funcs[RELEASE_NOTES_VERB])


def add_release_remove_verb(sub, func, *, parents=(), add_args=()):
    """Register the `release-remove` subparser on `sub`, once for the fleet.

    The `add_cr_depends_verb` shape: one delegator, a client's shared parent
    parsers, and its arg adders (its --agent and project-dir arguments)."""
    text = ("Remove one stray release record — a second record a label should "
            "never have gained — by its event "
            "id (DELETE …/projects/<key>/releases/<id>). Without --id it lists "
            "the label's records from GET …/releases and removes nothing. The "
            "removal is gated exactly as run deletion is: the project's "
            "allowRunDeletion toggle, which only a human sets, and "
            "--user-approved, given only after the user has approved this "
            "removal. The record is gone for good: use it to clean up a wrong "
            "record, never to rewrite a release that really shipped.")
    rr = sub.add_parser(
        RELEASE_REMOVE_VERB, parents=list(parents), help=text, description=text)
    rr.add_argument("--label", required=True,
                    help="The release label whose records to list or remove from.")
    rr.add_argument("--id",
                    help="The event id of the record to remove, one of the "
                         "label's records. Omit it to list them.")
    rr.add_argument("--user-approved", action="store_true",
                    help="State that the user has approved this removal. Without "
                         "it the board refuses, and nothing is removed.")
    for adder in add_args:
        adder(rr)
    rr.set_defaults(func=func)


RELEASE_START_VERB = "release-start"


def add_release_start_verb(sub, func, *, parents=(), add_args=()):
    """Register the `release-start` subparser on `sub`, once for the fleet.

    The `add_release_remove_verb` shape: one delegator, a client's shared
    parent parsers, and its arg adders (its --agent and project-dir
    arguments)."""
    text = ("Record that a proposed release has started — its branch was cut "
            "(POST …/projects/<key>/release-proposals/<label>/start). The "
            "board writes the start on the release's own record, with the time "
            "it arrived and the commit given. A repeat start answers the start "
            "already held and stores nothing. The board refuses a release that "
            "is not proposed, or that has shipped.")
    rs = sub.add_parser(
        RELEASE_START_VERB, parents=list(parents), help=text, description=text)
    rs.add_argument("--label", required=True,
                    help="The proposed release label that has started.")
    rs.add_argument("--commit",
                    help="The commit the release's branch was cut at. Default: "
                         "the project's `git rev-parse HEAD`.")
    for adder in add_args:
        adder(rs)
    rs.set_defaults(func=func)


def _start_refusal_help(resp, label):
    """(PURE) The `help` of a refused start: the board's own help, else where
    the project's release labels are listed, else (no board answer at all)
    the transport's next move."""
    steps = _core.server_failure_help(resp)
    if steps:
        return steps
    if _core.server_failure_body(resp) is not None:
        return [RELEASE_REMOVE_NO_RECORD_HELP]
    return [f"{RELEASE_START_VERB} --label {label} --agent <agentId>"]


def cmd_release_start(args, project_dir, ops):
    """Record `--label`'s start at `--commit`, the project's HEAD by default.

    Sends `POST …/release-proposals/<label>/start` with `{agentId, commit}`
    and relays the board: its `release` on success (exit 0), its `error` and
    `help` on a refusal (exit 1)."""
    emit = _core._status_emitter(args, ops)
    agent_id = ops.agent_id(args)
    label = args.label
    commit = getattr(args, "commit", None) or _core.head_commit(project_dir)
    if not commit:
        return _core._history_refusal(
            RELEASE_START_VERB, emit, ops, project_dir,
            f"no --commit given, and {project_dir} has no git HEAD to default to",
            [f"{RELEASE_START_VERB} --label {label} --commit <sha> --agent <agentId>"])
    path = (f"{_core.release_proposals_path(ops.project_key(project_dir))}"
            f"/{label}/start")
    resp = _core.http_request(ops.base_url, "POST", path,
                              {"agentId": agent_id, "commit": commit})
    if not resp.get("ok"):
        body = _core.server_failure_body(resp) or {}
        return _core._history_refusal(
            RELEASE_START_VERB, emit, ops, project_dir,
            str(body.get("error") or resp.get("error")),
            _start_refusal_help(resp, label))
    changed = bool(resp.get("changed", False))
    emit(RELEASE_START_VERB, True,
         {"label": label, "changed": changed, "release": resp.get("release"),
          "help": [f"history --release {label} — the release now reads as started"
                   if changed else
                   "the release had already started; nothing was stored"]},
         ops.context(project_dir, agent_id=agent_id), [],
         f"{RELEASE_START_VERB}: ok=True label={label} changed={changed}")
    return 0


def release_records(releases, label):
    """(PURE) The records `GET …/releases` answered for `label`, each with
    the fields a caller needs to name the one to remove."""
    return [{k: r[k] for k in RELEASE_REMOVE_FIELDS if k in r}
            for r in releases or []
            if isinstance(r, dict) and r.get("version") == label]


def _removal_command(label, record_id):
    """The command that removes `record_id` from `label`."""
    return (f"{RELEASE_REMOVE_VERB} --label {label} --id {record_id} "
            f"--user-approved --agent <agentId>")


def _delete_refusal_help(resp, label, record_id):
    """(PURE) The `help` of a refused DELETE: the board's own help, and on
    its 409 (approval not stated), which speaks the raw API, the verb's own
    retry command after it. A refusal with no help of its own gets the retry
    command alone."""
    steps = _core.server_failure_help(resp) or []
    if str(resp.get("error")).startswith("HTTP 409") or not steps:
        steps.append(_removal_command(label, record_id))
    return steps


def _remove_refusal(emit, ops, project_dir, error, help_steps):
    """A refused removal: ok:false, the error, a non-empty `help[]`; exit 1."""
    return _core._history_refusal(RELEASE_REMOVE_VERB, emit, ops, project_dir,
                                  error, help_steps)


def cmd_release_remove(args, project_dir, ops):
    """List `--label`'s release records, or remove the one `--id` names.

    Reads `GET …/releases` first, always. Without `--id` it answers the
    label's records and removes nothing. An `--id` that is not one of them is
    refused here, before any DELETE. Otherwise it sends the DELETE, with
    `userApproved` only when `--user-approved` is given, and relays the board:
    `removed` on success (exit 0), its `error` and `help` on a refusal
    (exit 1)."""
    emit = _core._status_emitter(args, ops)
    agent_id = ops.agent_id(args)
    label = args.label
    path = f"/api/v2/projects/{ops.project_key(project_dir)}/releases"
    read = ops.get(path) or {}
    if not read.get("ok"):
        return _remove_refusal(
            emit, ops, project_dir,
            f"could not read the project's releases: {read.get('error')}",
            _core.server_failure_help(read) or [
                (f"check the Crucible server is running / reachable at "
                 f"{ops.base_url}")])
    records = release_records(read.get("releases"), label)
    ids = [r["id"] for r in records if "id" in r]
    record_id = getattr(args, "id", None)
    if record_id is None:
        steps = [_removal_command(label, i) for i in ids] or [
            RELEASE_REMOVE_NO_RECORD_HELP]
        emit(RELEASE_REMOVE_VERB, True,
             {"label": label, "count": len(records), "records": records,
              "help": steps},
             ops.context(project_dir, agent_id=agent_id), [],
             f"{RELEASE_REMOVE_VERB}: ok=True label={label} count={len(records)}")
        return 0
    if record_id not in ids:
        return _remove_refusal(
            emit, ops, project_dir,
            f"{record_id} is not a release record of label {label}",
            [_removal_command(label, i) for i in ids] or [RELEASE_REMOVE_NO_RECORD_HELP])
    payload = {"agentId": agent_id}
    if getattr(args, "user_approved", False):
        payload["userApproved"] = True
    resp = _core.http_request(ops.base_url, "DELETE", f"{path}/{record_id}", payload)
    if not resp.get("ok"):
        body = _core.server_failure_body(resp) or {}
        return _remove_refusal(
            emit, ops, project_dir, str(body.get("error") or resp.get("error")),
            _delete_refusal_help(resp, label, record_id))
    emit(RELEASE_REMOVE_VERB, True,
         {"label": label, "removed": resp.get("removed"),
          "help": [f"{RELEASE_REMOVE_VERB} --label {label} --agent <agentId>"]},
         ops.context(project_dir, agent_id=agent_id), [],
         f"{RELEASE_REMOVE_VERB}: ok=True label={label} removed={record_id}")
    return 0


def is_calendar_date(text):
    """(PURE) Whether `text` is a real calendar day written `YYYY-MM-DD`."""
    if not _DATE_SHAPE.fullmatch(text):
        return False
    try:
        datetime.date.fromisoformat(text)
    except ValueError:
        return False
    return True


def completed_crs(release):
    """(PURE) The CRs a history row counts completed (its `waves[].crs`), in
    the order the row lists them, each once."""
    crs = []
    for wave in (release or {}).get("waves") or []:
        for cr in wave.get("crs") or []:
            if cr not in crs:
                crs.append(cr)
    return crs


def landing_plans(plans, crs):
    """(PURE) Each of `crs`' landing plan — its latest closed plan that
    recorded a merge (by `closedAt`; the later one of a tie) — keyed by CR. A
    plan closed without a merge is ignored; a CR with no landing plan has no
    key."""
    landing = {}
    for plan in plans or []:
        cr = plan.get("cr")
        if cr in crs and plan.get("merge") and (
                cr not in landing or (plan.get("closedAt") or 0)
                >= (landing[cr].get("closedAt") or 0)):
            landing[cr] = plan
    return landing


def release_notes_lines(crs, landing, queue_titles):
    """(PURE) One `- <title> (<CR id>)` line per completed CR: the landed
    ones by their landing plan's close, earliest first, then the rest in the
    history row's order. The title is the landing plan's, else the queue
    entry's, each run of whitespace in it written as one space; a CR with
    neither is its id alone."""
    landed = sorted((cr for cr in crs if cr in landing),
                    key=lambda cr: landing[cr].get("closedAt") or 0)
    lines = []
    for cr in landed + [cr for cr in crs if cr not in landing]:
        title = (landing.get(cr) or {}).get("title") or queue_titles.get(cr)
        title = " ".join(str(title or "").split())
        lines.append(f"- {title} ({cr})" if title else f"- {cr}")
    return lines


def build_release_notes_section(label, date, cr_lines):
    """(PURE) The section, one string per line: the dated heading, then —
    only when there is a line — the `### Changed` group and its lines."""
    section = [f"## [{label}] - {date}"]
    if cr_lines:
        section += ["", RELEASE_NOTES_GROUP, "", *cr_lines]
    return section


def heading_date(release, date):
    """The heading's date: `date` when given; else the UTC date of a shipped
    release's `shippedAt`; else today's UTC date."""
    if date:
        return date
    shipped_at = release.get("shippedAt")
    if release.get("state") == RELEASE_SHIPPED_STATE and shipped_at is not None:
        return datetime.datetime.fromtimestamp(
            shipped_at, tz=datetime.UTC).strftime("%Y-%m-%d")
    return datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%d")


def _usage_error(label, date):
    """What a usage refusal says was wrong, naming the usage form."""
    if label is None:
        reason = "--release <label> is required"
    elif not label:
        reason = "--release needs a label, not an empty string"
    else:
        reason = f"--date {date!r} is not a real YYYY-MM-DD date"
    return f"{reason}; usage: {RELEASE_NOTES_USAGE}"


def _read_refusal(emit, ops, project_dir, read, resp):
    """A failed read: exit 1, naming the read and its error, with the
    server-failure help the `history` verb gives."""
    return _core._history_refusal(
        RELEASE_NOTES_VERB, emit, ops, project_dir,
        f"could not read the project's {read}: {resp.get('error')}",
        _core.server_failure_help(resp) or [
            ("check CRUCIBLE_PROJECT_KEY in the project's .env names a "
             "project the board holds"),
            (f"check the Crucible server is running / reachable at "
             f"{ops.base_url}")])


def _label_refusal(emit, ops, project_dir, label, held):
    """A label with nothing to draft: one held but not in History yet, or
    one the project does not hold at all. Exit 1, with `history`'s help."""
    if held:
        return _core._history_refusal(
            RELEASE_NOTES_VERB, emit, ops, project_dir,
            f"release {label} is not in History yet: nothing shipped and no "
            f"CR completed", [RELEASE_NOT_IN_HISTORY_HELP])
    return _core._history_refusal(
        RELEASE_NOTES_VERB, emit, ops, project_dir, f"unknown release: {label}",
        ["history — lists every release label the project holds"])


def _emit_markdown(axi, section, legacy):
    """`--format markdown`: the section alone on stdout, ending in one
    newline; the human line, then each warning the envelope carries, on
    stderr, one line each."""
    _core.write_to_pipe("stdout", "\n".join(section) + "\n")
    _core.write_to_pipe("stderr", legacy + "\n")
    for warning in axi.get("warnings") or []:
        detail = " ".join(str(warning.get("detail")).split())
        _core.write_to_pipe("stderr",
                            f"warning: {warning.get('code')}: {detail}\n")


def cmd_release_notes(args, project_dir, ops):
    """Draft `--release <label>`'s CHANGELOG section from the board
    (read-only, no --agent).

    The reads, in order: the history; the closed plans; the queue only when a
    completed CR has no titled landing plan (its latest closed plan with a
    merge) to take its title from, at most once. A label
    missing from the history reads only the queue and the release proposals
    (`_history_label_is_held`), to tell a held label from an unknown one, and
    never the closed plans. `--format` picks the encoding: the envelope
    (`toon`, `json`) carries the section as `lines`; `markdown` prints the
    section alone. Every refusal is this verb's envelope (TOON under
    `markdown`): exit 2 for a usage refusal, 1 for the rest."""
    emit = _core._status_emitter(args, ops)
    label = getattr(args, "release", None)
    date = getattr(args, "date", None)
    if not label or (date is not None and not is_calendar_date(date)):
        _core._history_refusal(RELEASE_NOTES_VERB, emit, ops, project_dir,
                               _usage_error(label, date), [RELEASE_NOTES_USAGE])
        return 2
    project_key = ops.project_key(project_dir)
    history = ops.get(_core.history_path(project_key)) or {}
    if not history.get("ok"):
        return _read_refusal(emit, ops, project_dir, "history", history)
    release = next((r for r in history.get("releases") or []
                    if _core._history_label(r) == label), None)
    if release is None:
        held = _core._history_label_is_held(ops, project_key, label)
        return _label_refusal(emit, ops, project_dir, label, held)
    crs = completed_crs(release)
    if not crs and release.get("state") != RELEASE_SHIPPED_STATE:
        return _label_refusal(emit, ops, project_dir, label, True)
    plans = ops.get(_core.plans_status_path(ops.plans_path(project_dir),
                                            _core.PLANS_STATUS_CLOSED)) or {}
    if not plans.get("ok"):
        return _read_refusal(emit, ops, project_dir, "closed plans", plans)
    landing = landing_plans(plans.get("plans"), crs)
    queue_titles = {}
    if any(not (landing.get(cr) or {}).get("title") for cr in crs):
        queue = ops.get(f"/api/v2/projects/{project_key}/queue") or {}
        if not queue.get("ok"):
            return _read_refusal(emit, ops, project_dir, "queue", queue)
        queue_titles = {e.get("cr"): e.get("title")
                        for e in queue.get("entries") or [] if isinstance(e, dict)}
    cr_lines = release_notes_lines(crs, landing, queue_titles)
    date = heading_date(release, date)
    section = build_release_notes_section(label, date, cr_lines)
    fields = {"release": label, "state": release.get("state"),
              "date": date, "count": len(cr_lines),
              "lines": section,
              "help": [(f"{RELEASE_NOTES_VERB} --release {label} --format "
                        f"{RELEASE_NOTES_MARKDOWN}"), f"history --release {label}"]}
    legacy = f"{RELEASE_NOTES_VERB}: ok=True release={label} count={len(cr_lines)}"
    if getattr(args, "format", None) == RELEASE_NOTES_MARKDOWN:
        _emit_markdown(_core.axi_object(RELEASE_NOTES_VERB, True, fields,
                                        ops.context(project_dir), []),
                       section, legacy)
        return 0
    emit(RELEASE_NOTES_VERB, True, fields, ops.context(project_dir), [], legacy)
    return 0
