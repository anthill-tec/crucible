"""The release verbs the client fleet shares. `release-notes` drafts one
release's CHANGELOG section (Keep a Changelog) from what the board already
records — which CRs the release completed, when each landed, and their
titles. `release-remove` lists one label's release records and removes a
stray one, behind the board's run-deletion gate. `release-start` records
that a proposed release has started: its branch was cut at a commit.
`release-gate` reviews the whole release branch with no-mistakes, measured
from the project's git-flow production branch (which holds the last release).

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

import contextlib
import datetime
import io
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import typing
import urllib.parse
import uuid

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

#: The fields a listed proposal carries, each only when the board gave it.
PROPOSAL_REMOVE_FIELDS = ("id", "label", "targetAt", "startedAt", "startCommit", "timestamp")

#: The `kind` of a listed record: a shipped record, or the label's proposal.
RECORD_KIND_SHIPPED = "shipped"
RECORD_KIND_PROPOSAL = "proposal"

#: Where the labels a project holds are listed, for a label with no record.
RELEASE_REMOVE_NO_RECORD_HELP = "history — lists every release label the project holds"

#: The board's `code` on refusing a release's only shipped record.
ONLY_SHIPPED_RECORD_CODE = "only-shipped-record"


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
            "the label's shipped records (GET …/releases) and its proposal "
            "(GET …/release-proposals), each with a kind of `shipped` or "
            "`proposal`, and removes nothing; a proposal is removed by its id "
            "like a shipped record. The "
            "removal is gated exactly as run deletion is: the project's "
            "allowRunDeletion toggle, which only a human sets, and "
            "--user-approved, given only after the user has approved this "
            "removal. The record is gone for good: use it to clean up a wrong "
            "record, never to rewrite a release that really shipped. Of a "
            "label's shipped records, only a duplicate can be removed: the "
            "board refuses a release's only shipped record. Its proposal can "
            "be removed by its id.")
    rr = sub.add_parser(
        RELEASE_REMOVE_VERB, parents=list(parents), help=text, description=text)
    rr.add_argument("--label", required=True,
                    help="The release label whose records to list or remove from.")
    rr.add_argument("--id",
                    help="The event id of the record to remove, one of the "
                         "label's records or its proposal. Omit it to list them.")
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
    the fields a caller needs to name the one to remove, marked `shipped`."""
    return [{"kind": RECORD_KIND_SHIPPED, **{k: r[k] for k in RELEASE_REMOVE_FIELDS if k in r}}
            for r in releases or []
            if isinstance(r, dict) and r.get("version") == label]


def proposal_records(proposals, label):
    """(PURE) The proposal `GET …/release-proposals` answered for `label`,
    with the fields a caller needs to name it, marked `proposal`."""
    return [{"kind": RECORD_KIND_PROPOSAL,
             **{k: p[k] for k in PROPOSAL_REMOVE_FIELDS if k in p}}
            for p in proposals or []
            if isinstance(p, dict) and p.get("label") == label]


def _list_command(label):
    """The command that lists `label`'s records and removes nothing."""
    return f"{RELEASE_REMOVE_VERB} --label {label} --agent <agentId>"


def _removal_command(label, record_id):
    """The command that removes `record_id` from `label`."""
    return (f"{RELEASE_REMOVE_VERB} --label {label} --id {record_id} "
            f"--user-approved --agent <agentId>")


def _delete_refusal_help(resp, label, record_id):
    """(PURE) The `help` of a refused DELETE: the board's own help, and on
    its 409 (approval not stated), which speaks the raw API, the verb's own
    retry command after it. A refusal with no help of its own gets the retry
    command alone. A release's only shipped record can never be removed, so
    that refusal (`code: only-shipped-record`) gets no retry command: the
    board's help is followed by the verb's own list command instead, which
    lists the label's records (the list command alone if the board sent no
    help)."""
    steps = _core.server_failure_help(resp) or []
    if _core.server_failure_code(resp) == ONLY_SHIPPED_RECORD_CODE:
        steps.append(_list_command(label))
        return steps
    if str(resp.get("error")).startswith("HTTP 409") or not steps:
        steps.append(_removal_command(label, record_id))
    return steps


def _remove_refusal(emit, ops, project_dir, error, help_steps):
    """A refused removal: ok:false, the error, a non-empty `help[]`; exit 1."""
    return _core._history_refusal(RELEASE_REMOVE_VERB, emit, ops, project_dir,
                                  error, help_steps)


def cmd_release_remove(args, project_dir, ops):
    """List `--label`'s release records, or remove the one `--id` names.

    Reads `GET …/releases` and `GET …/release-proposals` first, always; a
    read the board refuses refuses the verb. Without `--id` it answers the
    label's shipped records and its proposal, each with its `kind`, and
    removes nothing. An `--id` that is not one of them is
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
    proposals = ops.get(_core.release_proposals_path(ops.project_key(project_dir))) or {}
    if not proposals.get("ok"):
        return _remove_refusal(
            emit, ops, project_dir,
            f"could not read the project's release proposals: {proposals.get('error')}",
            _core.server_failure_help(proposals) or [
                (f"check the Crucible server is running / reachable at "
                 f"{ops.base_url}")])
    records = [*release_records(read.get("releases"), label),
               *proposal_records(proposals.get("proposals"), label)]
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
          "help": [_list_command(label)]},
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


RELEASE_GATE_VERB = "release-gate"

#: The flag that asks the gate for its last result instead of a run.
RELEASE_GATE_STATUS_FLAG = "--status"

#: The tool the gate wraps, and the oldest version whose behaviour it relies on.
RELEASE_GATE_TOOL = "no-mistakes"
RELEASE_GATE_NEEDED_VERSION = (1, 106, 1)

#: The steps the gate always skips, whatever the project's `[gate] skip`
#: declares: the gate pushes nothing and opens nothing.
RELEASE_GATE_SKIP = "push,pr,ci"

#: git flow's defaults, used when the project's git config names none.
GITFLOW_PRODUCTION_DEFAULT = "master"
GITFLOW_RELEASE_PREFIX_DEFAULT = "release/"

#: The outcome no-mistakes reports for a run with nothing left to rule on, and
#: the one it reports for a run that ended past findings someone approved.
RELEASE_GATE_PASSED = "passed"
RELEASE_GATE_OVERRIDDEN = "passed-with-override"

#: The outcome the gate answers with its run left parked for the user.
RELEASE_GATE_AWAITING = "awaiting"

#: The answers `--respond` takes, as `axi respond --action` names them.
RELEASE_GATE_RESPONDS = ("approve", "fix", "skip")

#: The flags that give the user's answer, none of which `--status` takes.
_ANSWER_FLAGS = ("--respond", "--answer", "--findings", "--ignore",
                 "--instructions", "--text")

_TOOL_VERSION_SHAPE = re.compile(r"\bv?(\d+)\.(\d+)\.(\d+)\b")
_RELEASE_TAG_SHAPE = re.compile(r"v?\d+(\.\d+)*")


def add_release_gate_verb(sub, func, *, parents=(), add_args=()):
    """Register the `release-gate` subparser on `sub`, once for the fleet.

    The `add_release_start_verb` shape: one delegator, a client's shared
    parent parsers, and its arg adders (its --agent and project-dir
    arguments)."""
    text = ("Review the whole release with no-mistakes before it ships. Run "
            "on the release branch (git flow's release prefix, default "
            "`release/`, then the label); it runs `no-mistakes axi run "
            "--base-branch <base> --skip push,pr,ci --intent-file <file>`, "
            "never with --yes. The base is the project's git-flow production "
            "branch (`git config gitflow.branch.master`, default `master`), "
            "which holds the last release, so the review covers everything "
            "since it: never develop, never a value typed in. The intent file "
            "holds the release label, each CR the board's history lists as "
            "completed for it with its title, and the CHANGELOG's section for "
            "it. Push, PR and CI are always skipped, whatever `[gate] skip` "
            "declares; nothing is pushed. The gate drives the run and never "
            "aborts it. While it does, the board's Now shows the running gate "
            "for the release: its run id, branch, head, the step ladder as it "
            "changes and each answer given. At a parked gate holding only "
            "findings on documentation (`*.md`, `docs/**`, `CHANGELOG*`) it "
            "has no-mistakes fix them. The gate never approves. Any other "
            "gate is the user's to answer: one with a finding marked "
            "`ask-user`, one on any other file or on none, a review question "
            "(`question-<id>`), or a documentation finding whose last fix "
            "changed nothing; a step parked with no findings; and a gate that "
            "lists fewer findings than its step counts. The gate then answers "
            "nothing, leaves the run parked and answers outcome `awaiting` "
            "(ok: false, exit 1) with every finding at the gate in `findings` "
            "as {id, severity, file, action, description}, what the gate says "
            "beyond them (its step, status, risk and note) in `gate`, and the "
            "commands that answer it in `help`, a fix naming no findings when "
            "the gate lists none. `--respond approve|fix|skip` answers the "
            "findings and `--answer <question-id> --text <answer>` a review "
            "question; each drives the run on under the same rules. A finding "
            "the user approves or skips is settled and does not stop the "
            "release. A run that ends `passed-with-override` passes only when "
            "the user's approval at its `test` step is on record for that "
            "run: given in this call, or recorded on the board as a gate "
            "decision by an earlier one. An approval at another step, one "
            "given outside the client, or a record the board cannot answer "
            "does not count, and the override is refused; the run is sealed "
            "`passed` when the gate accepts it, else `failed`. `stopped` holds the findings "
            "filed for the run that nobody answered, as {id, step, severity, "
            "file, description}. Every `axi run`, `axi respond` and `axi "
            "answer` passes `--wait <w>s`, w being 1800 or the budget left, the client limit "
            "`release_gate_wait_ms` (two hours by default); a wait that ends "
            "with the run still going (`axi status`) is spent and the run is "
            "reattached. Once the budget is spent with the run still going "
            "the gate answers outcome `running` (ok: false, exit 1), files "
            "its record `running` and brings nothing home: run the gate "
            "again. After the run ends, `no-mistakes axi sync "
            "--recover` brings the run's fix commits onto the local release "
            "branch; they are listed in `fixes` (sha and subject). Run again, "
            "the gate resumes: it reattaches the branch's active run (`axi "
            "run` with no intent), or recovers a finished run's commits "
            "before it starts a new one. When nothing stopped and the run "
            "passed, the gate goes on to its own two stages, which commit "
            "and push nothing. First `release-checks`: CHANGELOG.md as "
            "committed at HEAD must hold a dated `## [X.Y.Z] - YYYY-MM-DD` "
            "section with notes under it; then the project's `[release] "
            "check` from its own crucible.toml runs once in the project "
            "directory, without a shell, `{release}` replaced by the label, "
            "and a non-zero exit fails the stage with the command's stdout "
            "and stderr (with none declared the stage passes and says so). "
            "Then `verification`: one full `pre-merge-gate --release X.Y.Z` "
            "through this client, under the gate's agent, never scoped, "
            "filing every suite under the release; a red suite fails it, "
            "naming the red suites. Each stage that ran is listed after "
            "no-mistakes' steps as {step, status, detail}. The envelope "
            "carries release, branch, base, baseTag, run, outcome, steps, "
            "fixes and stopped, and findings when it is awaiting; ok: true and exit 0 only when every stage "
            "passed, otherwise ok: false and exit 1, with an error naming the "
            "stage that stopped and a help saying a stopping finding the user "
            "rules on becomes a release-fix CR on the release branch, and "
            "that release-gate is re-run once it lands. The gate files its "
            "record on the board as it goes, as `release-gate` milestones "
            "under the release; a filing that fails is a warning only. "
            "Refused before anything runs (ok: "
            "false, exit 1) when not on the release branch; when origin's "
            "production branch tip does not carry the project's newest "
            "release tag; when no-mistakes is missing or older than 1.106.1 "
            "(`no-mistakes update`); and when the repository has no "
            "`no-mistakes` remote (`no-mistakes init`).")
    rg = sub.add_parser(
        RELEASE_GATE_VERB, parents=list(parents), help=text, description=text)
    rg.add_argument("--release", required=True,
                    help="The release label X.Y.Z the release branch carries.")
    rg.add_argument(
        RELEASE_GATE_STATUS_FLAG, action="store_true",
        help=("Answer the release's last gate result and run nothing: one read "
              "of the board's `release-gate` records of the release (GET "
              "…/milestones?type=release-gate&label=X.Y.Z), answering the newest "
              "run's newest snapshot as release, gateRun, outcome, head (the "
              "commit it was filed on), stoppedAt (the first failed stage, else "
              "the first stopping finding's step; absent when none) and filedAt; "
              "exit 0 whatever the outcome. Needs no --agent and works on any "
              "branch; no record, or a board that refuses or cannot be reached, "
              "answers ok: false, exit 1. Given with --respond, --answer, "
              "--findings, --ignore, --instructions or --text it is refused "
              "(ok: false, exit 1), and nothing is sent or read."))
    rg.add_argument(
        "--respond", choices=RELEASE_GATE_RESPONDS,
        help=("Give the user's answer to the findings the release's run is "
              "parked on (`axi respond`), then drive the run on. Never starts a "
              "run: refused when none is parked. Not with --answer."))
    rg.add_argument(
        "--findings", metavar="IDS",
        help="With --respond fix: the finding ids to fix, comma-separated.")
    rg.add_argument(
        "--ignore", metavar="IDS",
        help=("With --respond fix: the finding ids to leave as they are, "
              "comma-separated. no-mistakes refuses a fix that leaves a finding "
              "out of both lists, and the run stays parked."))
    rg.add_argument(
        "--instructions", metavar="TEXT",
        help="With --respond: guidance for the fix, in the user's words.")
    rg.add_argument(
        "--answer", metavar="QUESTION_ID",
        help=("Give the user's answer to the review question of that id "
              "(`question-<id>`, as `findings` lists it; `axi answer`), then "
              "drive the run on. Needs --text. Never starts a run: refused when "
              "none is parked. With another question still open the gate answers "
              "`awaiting` again."))
    rg.add_argument("--text", help="With --answer: the answer's text.")
    rg.add_argument(
        "--format", default=_core.AXI_FORMAT_TOON, choices=_core.AXI_FORMATS,
        help="Output encoding: `toon` (default) or `json`, the same envelope.")
    for adder in add_args:
        adder(rg)
    rg.set_defaults(func=func)


def _gate_git(project_dir, *args):
    """`git <args>` in the project, stripped stdout; None when git fails (an
    unset config key, a missing ref) or is absent."""
    try:
        done = subprocess.run(["git", *args], cwd=project_dir,
                              capture_output=True, text=True, check=False)
    except OSError:
        return None
    return done.stdout.strip() if done.returncode == 0 else None


def release_branch_name(project_dir, label):
    """The branch the release must be gated on: git flow's release prefix
    (`gitflow.prefix.release`, default `release/`), then the label."""
    prefix = _gate_git(project_dir, "config", "gitflow.prefix.release")
    return f"{prefix or GITFLOW_RELEASE_PREFIX_DEFAULT}{label}"


def production_branch_name(project_dir):
    """The project's git-flow production branch (`gitflow.branch.master`,
    default `master`): the branch that holds the last release."""
    return (_gate_git(project_dir, "config", "gitflow.branch.master")
            or GITFLOW_PRODUCTION_DEFAULT)


def _version_key(tag):
    """(PURE) A release tag's numbers, to order tags by version."""
    return tuple(int(n) for n in re.findall(r"\d+", tag))


def newest_release_tag(project_dir):
    """The project's newest release tag by version, or None when it has none."""
    listed = _gate_git(project_dir, "tag", "--list") or ""
    tags = [t for t in listed.splitlines() if _RELEASE_TAG_SHAPE.fullmatch(t)]
    return max(tags, key=_version_key) if tags else None


def tool_version(text):
    """(PURE) The `(major, minor, patch)` a `no-mistakes --version` answer
    names, or None when it names none."""
    match = _TOOL_VERSION_SHAPE.search(text or "")
    return tuple(int(n) for n in match.groups()) if match else None


def _needed_version_text():
    return ".".join(str(n) for n in RELEASE_GATE_NEEDED_VERSION)


def _tool_refusal(no_mistakes_path):
    """The refusal of a missing or too-old no-mistakes, as `(error, help)`,
    or None when the installed one is new enough."""
    needed = _needed_version_text()
    if not no_mistakes_path:
        return (f"no `{RELEASE_GATE_TOOL}` on PATH: the gate needs "
                f"{RELEASE_GATE_TOOL} {needed} or later",
                [f"install {RELEASE_GATE_TOOL} {needed} or later, then run "
                 f"`{RELEASE_GATE_TOOL} update` to keep it current"])
    try:
        done = subprocess.run([no_mistakes_path, "--version"], capture_output=True,
                              text=True, stdin=subprocess.DEVNULL, check=False)
        answer = done.stdout if done.returncode == 0 else ""
    except OSError as exc:
        answer = ""
        said = f"could not run `{RELEASE_GATE_TOOL} --version`: {exc}"
    else:
        said = f"`{RELEASE_GATE_TOOL} --version` answered {answer.strip()!r}"
    version = tool_version(answer)
    if version is not None and version >= RELEASE_GATE_NEEDED_VERSION:
        return None
    return (f"{said}; the gate needs {RELEASE_GATE_TOOL} {needed} or later",
            [f"`{RELEASE_GATE_TOOL} update` to install {needed} or later"])


def _fetch_refusal(project_dir, base):
    """Fetch origin's production branch and its tags (`git fetch origin <base>
    --tags`), so the base check and the newest release tag read origin as it
    is, not as last fetched. The refusal of a fetch that fails, as `(error,
    help)` naming git's own error, or None when it succeeds."""
    argv = ["git", "fetch", "origin", base, "--tags"]
    try:
        done = subprocess.run(argv, cwd=project_dir, capture_output=True,
                              text=True, stdin=subprocess.DEVNULL, check=False)
    except OSError as exc:
        said = str(exc)
    else:
        if done.returncode == 0:
            return None
        said = (done.stderr or done.stdout).strip() or f"exit {done.returncode}"
    return (f"`{' '.join(argv)}` failed, so origin's {base} tip cannot be "
            f"checked: {said}",
            [f"make origin reachable, then git fetch origin and re-run "
             f"{RELEASE_GATE_VERB}"])


def _base_refusal(project_dir, base, tag):
    """The refusal of an origin production tip that does not carry the newest
    release tag, as `(error, help)`, or None when it carries it (or the
    project has no release tag, when there is nothing to check). It reads
    origin's tip as `_fetch_refusal` just fetched it."""
    if tag is None:
        return None
    tip = f"refs/remotes/origin/{base}"
    carried = (_gate_git(project_dir, "tag", "--points-at", tip) or "").splitlines()
    if tag in carried:
        return None
    return (f"origin's {base} tip does not carry the project's newest release "
            f"tag {tag}: the gate measures from {base}, which must hold the "
            f"last release",
            [f"git fetch origin, then check origin/{base} is at {tag} "
             f"(`git describe --tags --exact-match origin/{base}`)"])


def changelog_section(project_dir, label):
    """The CHANGELOG's `## [label]` section, its heading and body verbatim up
    to the next `## ` heading (trailing blank lines dropped), or None when the
    project's CHANGELOG.md has no such section."""
    try:
        with open(os.path.join(project_dir, "CHANGELOG.md"), encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    except FileNotFoundError:
        return None
    start = next((i for i, line in enumerate(lines)
                  if line.startswith(f"## [{label}]")), None)
    if start is None:
        return None
    end = next((i for i in range(start + 1, len(lines))
                if lines[i].startswith("## ")), len(lines))
    return "\n".join(lines[start:end]).rstrip("\n").rstrip()


def build_gate_intent(label, base, tag, cr_lines, section):
    """(PURE) The intent no-mistakes is given: the release, what it is
    measured from, each CR it completed with its title, and its CHANGELOG
    section."""
    measured = f"{base} (release {tag})" if tag else base
    parts = [f"Release {label}: review the whole release, everything since "
             f"the last release, measured from {measured}.",
             "",
             f"CRs completed for {label}:",
             *(cr_lines or ["- none recorded"]),
             "",
             f"CHANGELOG section for {label}:",
             section if section is not None else
             f"(CHANGELOG.md has no [{label}] section)"]
    return "\n".join(parts) + "\n"


def _gate_read_refusal(emit, ops, project_dir, read, resp):
    """A failed board read: the intent cannot be built, so the gate stops
    before anything runs."""
    return _core._history_refusal(
        RELEASE_GATE_VERB, emit, ops, project_dir,
        f"could not read the project's {read}: {resp.get('error')}",
        _core.server_failure_help(resp) or [
            f"check the Crucible server is running / reachable at {ops.base_url}"])


def _gate_cr_lines(ops, project_dir, label):
    """The release's completed CRs, one `- <title> (<CR>)` line each, as
    `(lines, None)`, or `(None, (read, resp))` naming a failed read."""
    project_key = ops.project_key(project_dir)
    history = ops.get(_core.history_path(project_key)) or {}
    if not history.get("ok"):
        return None, ("history", history)
    release = next((r for r in history.get("releases") or []
                    if _core._history_label(r) == label), None)
    crs = completed_crs(release)
    if not crs:
        return [], None
    plans = ops.get(_core.plans_status_path(ops.plans_path(project_dir),
                                            _core.PLANS_STATUS_CLOSED)) or {}
    if not plans.get("ok"):
        return None, ("closed plans", plans)
    landing = landing_plans(plans.get("plans"), crs)
    queue_titles = {}
    if any(not (landing.get(cr) or {}).get("title") for cr in crs):
        queue = ops.get(f"/api/v2/projects/{project_key}/queue") or {}
        if not queue.get("ok"):
            return None, ("queue", queue)
        queue_titles = {e.get("cr"): e.get("title")
                        for e in queue.get("entries") or [] if isinstance(e, dict)}
    return release_notes_lines(crs, landing, queue_titles), None


def _pre_run_refusal(project_dir, label, base, tag, no_mistakes_path):
    """The first refusal after the branch check, in order — the base check,
    the tool, the `no-mistakes` remote — as `(error, help)`, or None when the
    gate may run."""
    refusal = (_base_refusal(project_dir, base, tag)
               or _tool_refusal(no_mistakes_path))
    if refusal is None and RELEASE_GATE_TOOL not in (
            _gate_git(project_dir, "remote") or "").split():
        refusal = (f"the repository has no `{RELEASE_GATE_TOOL}` remote",
                   [f"`{RELEASE_GATE_TOOL} init` in the repository, then "
                    f"{RELEASE_GATE_VERB} --release {label} --agent <agentId>"])
    return refusal


#: The longest one `axi run`, `axi respond` or `axi answer` waits for the
#: run's next gate or end, in seconds; a shorter wait is asked for when less budget is left.
RELEASE_GATE_WAIT_SECONDS = 1800

#: The client limit holding the gate's whole budget for waiting out its run.
RELEASE_GATE_WAIT_LIMIT = "release_gate_wait_ms"

#: The most gates one gate run answers before it gives the run back
#: unfinished: a run that keeps parking past this is left for the operator,
#: never aborted.
RELEASE_GATE_MAX_ROUNDS = 100

#: The next actions `axi status` names for a run the branch already has: an
#: active run to reattach, and a terminal one whose commits are still in the gate.
_NEXT_CONTINUE_ACTIVE_RUN = "continue_active_run"
_NEXT_RECOVER_CUSTODY = "recover_custody"

#: How no-mistakes marks a finding only the user may answer, and the id of a
#: question its reviewer asked.
_ACTION_ASK_USER = "ask-user"
_QUESTION_ID_PREFIX = "question-"

#: The status of a gate parked past a fix round, the trigger of such a round
#: in `axi rounds`, and what its summary says when it changed nothing.
_GATE_PAST_A_FIX = "fix_review"
_FIX_ROUND = "auto_fix"
_FIX_CHANGED_NOTHING = "no changes applied"

#: The step whose approval no-mistakes reports as `passed-with-override`
#: (the gate skips CI, the other step that ends a run so).
_TEST_STEP = "test"

#: The board's events list read first when looking for a run's gate, the
#: server's own default `limit`; each further read doubles it.
_EVENTS_PAGE = 50


def is_documentation_file(path):
    """(PURE) Whether a finding's file is documentation, the one kind the
    gate has no-mistakes fix on its own: markdown anywhere, anything under
    `docs/`, and the CHANGELOG. A finding on no file is not."""
    if not path:
        return False
    path = str(path).replace("\\", "/").removeprefix("./")
    name = path.rsplit("/", 1)[-1]
    return (path.lower().endswith(".md") or path.startswith("docs/")
            or name.startswith("CHANGELOG"))


def is_question(finding):
    """(PURE) Whether a finding is a review question, which only `axi answer`
    answers."""
    return str(finding.get("id") or "").startswith(_QUESTION_ID_PREFIX)


def is_plain_doc_finding(finding):
    """(PURE) Whether the gate may have no-mistakes fix a finding without
    asking: one on documentation that has an id to name it by, and that is
    neither marked for the user nor a review question."""
    return (bool(finding.get("id")) and is_documentation_file(finding.get("file"))
            and finding.get("action") != _ACTION_ASK_USER and not is_question(finding))


def gate_answer(findings):
    """(PURE) The `axi respond` arguments the gate itself gives a parked gate:
    fix its findings when every one is a plain documentation finding; None
    when the gate lists none or any finding is the user's to answer. The gate
    never approves."""
    if not findings or not all(is_plain_doc_finding(f) for f in findings):
        return None
    return ["--action", "fix", "--findings", ",".join(str(f["id"]) for f in findings)]


def step_findings_count(answer, step):
    """(PURE) How many findings the run's `steps` table counts for `step`; 0
    when its row gives no count."""
    run = answer.get("run") if isinstance(answer.get("run"), dict) else {}
    for row in run.get("steps") or []:
        if isinstance(row, dict) and row.get("step") == step:
            count = row.get("findings")
            if isinstance(count, bool):
                return 0
            if isinstance(count, int):
                return count
            text = str(count).strip() if count is not None else ""
            return int(text) if text.isdigit() else 0
    return 0


def _gate_findings(gate):
    """The parked gate's findings, as dicts."""
    return [f for f in gate.get("findings") or [] if isinstance(f, dict)]


def _gate_call(no_mistakes_path, project_dir, *argv):
    """Run `no-mistakes <argv>` in the project; answers `(code, decoded
    answer or {}, said)`, where `said` is its raw output."""
    done = subprocess.run([no_mistakes_path, *argv], cwd=project_dir,
                          capture_output=True, text=True,
                          stdin=subprocess.DEVNULL, check=False)
    return _gate_reply(done.returncode, done.stdout, done.stderr)


def _gate_reply(code, stdout, stderr):
    """(PURE) A no-mistakes call's `(code, decoded answer or {}, said)`,
    from its exit code and its two streams."""
    answer = _core._decode_axi_snapshot(stdout) if stdout.strip() else None
    said = stdout.strip() or stderr.strip()
    return code, answer if isinstance(answer, dict) else {}, said


def _next_action(answer):
    """The code of the `branch_sync.next_action` an answer names, or None."""
    sync = answer.get("branch_sync")
    action = sync.get("next_action") if isinstance(sync, dict) else None
    return action.get("code") if isinstance(action, dict) else None


def _answer_error(answer, code, said):
    """What a no-mistakes answer refused, or None when it did not."""
    if answer.get("error"):
        return str(answer["error"])
    if code != 0 and not answer:
        return said or f"exit {code}"
    return None


def _wait_args(seconds):
    """The `--wait` arguments of a call that waits `seconds` on the run."""
    return ["--wait", f"{seconds}s"]


def _run_active(status):
    """Whether an `axi status` answer shows the branch's run still going."""
    run = status.get("run")
    return ((isinstance(run, dict) and run.get("status") == "running")
            or _next_action(status) == _NEXT_CONTINUE_ACTIVE_RUN)


def _run_parked(status):
    """Whether an `axi status` answer shows the branch's run parked at a
    gate."""
    return _run_active(status) and isinstance(status.get("gate"), dict)


def _wait_for(left_ms):
    """(PURE) The wait the next call on the run asks for with `left_ms` milliseconds of budget: the smaller of
    `RELEASE_GATE_WAIT_SECONDS` and the whole seconds left."""
    return min(RELEASE_GATE_WAIT_SECONDS, left_ms // 1000)


def _run_known(status):
    """Whether an `axi status` answer holds the branch's run, its steps
    included."""
    run = status.get("run")
    return isinstance(run, dict) and bool(run.get("id"))


def _status_run_id(status):
    """The id of the run an `axi status` answer names, or None."""
    run = status.get("run")
    if isinstance(run, dict) and run.get("id"):
        return str(run["id"])
    sync = status.get("branch_sync")
    pipeline = sync.get("pipeline") if isinstance(sync, dict) else None
    if isinstance(pipeline, dict) and pipeline.get("run"):
        return str(pipeline["run"])
    return None


def _start_or_reattach(no_mistakes_path, project_dir, base, intent, waiting_call,
                       recorded, on_status=None):
    """Start the gate's run, or pick up the one the branch already has;
    `waiting_call(*argv)` makes the run call, waiting.

    An active run is reattached: `axi run` with no intent, once
    `recorded(run_id)` has answered the stopping records already filed for
    it. A terminal run whose commits are still in the gate is recovered
    first, so the new run starts from the branch with every earlier fix on
    it. Answers `(code, answer, said, stopped)` of the run call, `stopped`
    being the reattached run's records ([] for a new run), or `(None,
    status, error, [])` when the recovery before a new run was refused,
    `status` being the `axi status` read when it knows the run (else {}).
    `on_status`, when given, is handed that first `axi status` read."""
    _code, status, _said = _gate_call(no_mistakes_path, project_dir, "axi", "status")
    if on_status is not None:
        on_status(status)
    if _run_active(status):
        stopped = recorded(_status_run_id(status))
        return *waiting_call("axi", "run"), stopped
    action = _next_action(status)
    if action == _NEXT_RECOVER_CUSTODY:
        code, answer, said = _gate_call(no_mistakes_path, project_dir,
                                        "axi", "sync", "--recover")
        error = _answer_error(answer, code, said)
        if error is not None:
            return (None, status if _run_known(status) else {},
                    f"recovering the last run's commits was refused: {error}", [])
    with tempfile.TemporaryDirectory(prefix="release-gate-") as tmp:
        intent_file = os.path.join(tmp, "intent.md")
        with open(intent_file, "w", encoding="utf-8") as fh:
            fh.write(intent)
        return *waiting_call("axi", "run", "--base-branch", base,
                             "--skip", RELEASE_GATE_SKIP, "--intent-file", intent_file), []


#: What a gate run answers when its wait budget is spent with the run still
#: going.
_BUDGET_SPENT = (f"the run is still going after the gate's wait budget "
                 f"({RELEASE_GATE_WAIT_LIMIT}) was spent; it is left "
                 f"active, never aborted")


#: The fields of a parked gate's finding that the gate posted for it carries.
GATE_FINDING_FIELDS = ("id", "severity", "file", "action", "description")


def posted_findings(decoded):
    """(PURE) A parked snapshot's findings as its posted gate carries them,
    each `{id, severity, file, action, description}` (a field no-mistakes
    left out is ""); None when the snapshot is parked at no gate."""
    gate = decoded.get("gate") if isinstance(decoded, dict) else None
    if not isinstance(gate, dict):
        return None
    return [{key: str(f.get(key) or "") if key == "id" else f.get(key) or ""
             for key in GATE_FINDING_FIELDS} for f in _gate_findings(gate)]


def parked_gate_said(decoded):
    """(PURE) What a parked snapshot's gate says beyond its findings, as
    no-mistakes gave it: its step, status, risk, note and any other field."""
    gate = decoded.get("gate") if isinstance(decoded, dict) else None
    if not isinstance(gate, dict):
        return {}
    return {key: value for key, value in gate.items() if key != "findings"}


def _with_findings(gate, decoded):
    """(PURE) `gate` with the parked snapshot's findings, when it has a gate."""
    findings = posted_findings(decoded)
    return gate if findings is None else dict(gate, findings=findings)


def gate_decision(respond_args, step):
    """(PURE) The decision an `axi respond` with `respond_args` gives at
    `step`, as `gate-respond` records one, less its `runId`."""
    decision = {"action": respond_args[respond_args.index("--action") + 1]}
    if step:
        decision["step"] = step
    if "--findings" in respond_args:
        decision["findings"] = respond_args[respond_args.index("--findings") + 1].split(",")
    if "--instructions" in respond_args:
        decision["instructions"] = respond_args[respond_args.index("--instructions") + 1]
    return decision


class UserAnswer(typing.NamedTuple):
    """The user's answer to a parked run: the no-mistakes call that gives it
    (`argv`), and the decision it is recorded as, less its step and run."""

    argv: list
    decision: dict


def _id_list(text):
    """(PURE) A comma-separated list of ids, spaces and empty parts dropped."""
    return ",".join(part.strip() for part in (text or "").split(",") if part.strip())


def user_answer(args):
    """(PURE) The `UserAnswer` that `--respond` or `--answer` gives, None when
    neither is given. Raises `ValueError` for flags that make no whole
    answer."""
    respond, question = getattr(args, "respond", None), getattr(args, "answer", None)
    detail = [flag for flag in ("findings", "ignore", "instructions")
              if getattr(args, flag, None) is not None]
    text = getattr(args, "text", None)
    if respond is not None and question is not None:
        raise ValueError("--respond answers findings and --answer a review question: "
                         "give one of them")
    if detail and respond is None:
        raise ValueError(f"--{detail[0]} goes with --respond")
    if text is not None and question is None:
        raise ValueError("--text goes with --answer")
    if question is not None:
        if not question.strip() or not (text or "").strip():
            raise ValueError("--answer needs the question's id and --text with the answer")
        return UserAnswer(["axi", "answer", "--question", question, "--answer", text],
                          {"action": "answer", "findings": [question],
                           "instructions": text})
    if respond is None:
        return None
    given = ["--action", respond]
    for flag, value in (("--findings", _id_list(getattr(args, "findings", None))),
                        ("--ignore", _id_list(getattr(args, "ignore", None))),
                        ("--instructions", getattr(args, "instructions", None))):
        if value:
            given += [flag, value]
    return UserAnswer(["axi", "respond", *given], gate_decision(given, None))


class NoParkedRun(Exception):
    """The user's answer has no parked run to go to; nothing was sent."""


def _stops_key(stopped):
    return tuple(str(s.get("id")) for s in stopped)


class GateStream:
    """The release gate's run, streamed to Now and History while the gate
    drives it.

    `call(*argv)` runs each `axi run`, `axi respond` and `axi answer` as a
    process in the project and, while it goes, follows the run's ladder through the shared
    stream (`stream_axi_ladder`): each distinct ladder is posted as an
    in-flight gate for the release, a parked one with its findings, under the
    run identity (`DrivenRunIdentity`), which is heartbeated on every poll.
    `post` puts a parked answer up, `seal` the run's end, `decided` records an
    answer the gate gave as a gate decision under the caller, and `close`
    removes the run identity. A post the board refuses or never answers
    leaves the gate's outcome alone.

    History's `release-gate` record (`file(snapshot, stopped, fixes, own)`)
    is filed at every answer (`answered`) and at each ladder change the
    stream reads in between (`streamed`); a ladder already filed, or the one
    the run was in when the gate started (`saw`), is never filed again, and
    an answer the stream has just filed as it is is not filed twice."""

    def __init__(self, no_mistakes_path, project_dir, agent_id, label, intent,
                 ops, trap, file):
        self.nm = no_mistakes_path
        self.project_dir = project_dir
        self.agent_id = agent_id
        self.label = label
        self.intent = next(iter(intent.splitlines()), RELEASE_GATE_VERB)
        self.ops = ops
        self.context = _core.fleet_context() or None
        self.run = _core.DrivenRunIdentity(RELEASE_GATE_VERB, agent_id, project_dir,
                                           ops, trap)
        self._file = file
        self._filed = set()
        self._streamed = None

    def call(self, *argv, observe=None):
        """Run `no-mistakes <argv>` in the project, streaming the run's
        ladder while it goes; `observe(decoded)` sees every snapshot read.
        Answers as `_gate_call`."""
        with tempfile.TemporaryFile(mode="w+") as out, \
                tempfile.TemporaryFile(mode="w+") as err:
            proc = subprocess.Popen([self.nm, *argv], cwd=self.project_dir,
                                    stdout=out, stderr=err,
                                    stdin=subprocess.DEVNULL)
            _core.stream_axi_ladder(
                proc, self.nm, self.intent, self.project_dir, self.agent_id,
                self.context, self.ops, self.label, heartbeat=self.run.heartbeat,
                poster_for=self.run.poster_for, observe=observe,
                cwd=self.project_dir, extend=_with_findings)
            code = proc.wait()
            out.seek(0)
            err.seek(0)
            return _gate_reply(code, out.read(), err.read())

    def _post(self, decoded, gate):
        self.ops.post_gate(self.project_dir, self.run.poster_for(decoded), gate,
                           self.context, self.label)

    def post(self, decoded):
        """Post a parked answer in flight, with its findings."""
        if _core.axi_snapshot_in_flight(decoded):
            gate, _ = _core.gate_from_axi(decoded, self.intent, final=False)
            self._post(decoded, _with_findings(gate, decoded))

    def seal(self, decoded, override_accepted=False):
        """Post the run's end as its seal, when it names an outcome. A run
        ending `passed-with-override` is sealed `passed` when the gate
        accepts the override (`override_accepted`), else `failed`."""
        gate, _ = _core.gate_from_axi(decoded, self.intent, final=True)
        if decoded.get("outcome") == RELEASE_GATE_OVERRIDDEN and not gate.get("outcome"):
            gate = {"intent": gate["intent"],
                    "outcome": RELEASE_GATE_PASSED if override_accepted else STAGE_FAILED,
                    **gate}
        if gate.get("outcome"):
            self._post(decoded, gate)

    def decided(self, decision, run_id, accepted):
        """Record an answer the gate gave the run `run_id` once no-mistakes
        `accepted` it; a refused one is not recorded."""
        if not accepted or run_id is None:
            return
        resp = _core.post_gate_decision(self.ops.project_key(self.project_dir),
                                        self.agent_id, dict(decision, runId=run_id),
                                        self.ops.post, self.context)
        if not resp.get("ok"):
            print(f"{RELEASE_GATE_VERB}: decision NOT recorded for run={run_id}: "
                  f"{resp.get('error') or 'the board did not accept it'}",
                  file=sys.stderr)

    def saw(self, status):
        """The ladder the run is in as the gate starts, never filed again."""
        if _run_known(status):
            self._filed.add(_core.axi_ladder_identity(status))

    def answered(self, reply, stopped):
        ladder = _core.axi_ladder_identity(reply)
        streamed, self._streamed = self._streamed, None
        self._filed.add(ladder)
        if (ladder, _stops_key(stopped)) != streamed:
            self._file(reply, stopped, [], [])

    def streamed(self, decoded, stopped):
        if not _core.axi_snapshot_in_flight(decoded):
            return
        ladder = _core.axi_ladder_identity(decoded)
        if ladder in self._filed:
            return
        self._filed.add(ladder)
        self._streamed = (ladder, _stops_key(stopped))
        self._file(decoded, stopped, [], [])

    def close(self):
        self.run.close()


class AskedAnswer(typing.NamedTuple):
    """An answer sent to a parked run, until no-mistakes' reply says whether
    it was taken: the decision it gives, the run, the answer the run was
    parked with (`at`), and whether the user gave it."""

    decision: dict
    run_id: str | None
    at: dict
    by_user: bool

    def accepted(self, reply, error, status):
        """Whether no-mistakes took it: its reply names the run, or, when the
        reply refused, the `axi status` read after it shows the step moved on
        from where it was parked."""
        if error is None:
            return _core.axi_run_id(reply) is not None
        step = self.decision.get("step")
        moved = _core.axi_step_status(status, self.run_id, step)
        return moved is not None and moved not in (
            _core.AXI_AWAITING_APPROVAL,
            _core.axi_step_status(self.at, self.run_id, step))


class DriveEnd(typing.NamedTuple):
    """Where a drive left the run: its last answer (its status when a wait ran
    out), the stopping records, what went wrong (None when the run ended or
    was handed over), the outcome of a run left going (`left`: `running` once
    the budget is spent, `awaiting` when it is parked for the user, None when
    the run ended), whether the user's approval at its `test` step is on
    record, and, when the board's record of its decisions could not be read
    to tell, why (`unread`)."""

    answer: dict
    stopped: list
    error: str | None
    left: str | None = None
    approved: bool = False
    unread: str | None = None


def step_rounds(no_mistakes_path, project_dir, run_id, step):
    """The rounds `axi rounds` records for `step` of the run, oldest first;
    None when they cannot be read."""
    if not run_id or not step:
        return None
    done = subprocess.run([no_mistakes_path, "axi", "rounds", "--run", str(run_id),
                           "--step", str(step), "--json"], cwd=project_dir,
                          capture_output=True, text=True,
                          stdin=subprocess.DEVNULL, check=False)
    if done.returncode != 0:
        return None
    try:
        said = json.loads(done.stdout)
    except ValueError:
        return None
    rounds = said.get("rounds") if isinstance(said, dict) else None
    if not isinstance(rounds, list) or not all(isinstance(r, dict) for r in rounds):
        return None
    return rounds


def fix_changed_nothing(rounds):
    """(PURE) Whether a step's newest round is a fix that changed nothing;
    None when the rounds do not tell what the last fix did."""
    newest = rounds[-1] if rounds else {}
    summary = newest.get("fix_summary")
    if newest.get("trigger") != _FIX_ROUND or not summary:
        return None
    return str(summary).strip().lower() == _FIX_CHANGED_NOTHING


def _gate_run_id(gate):
    """(PURE) The no-mistakes run a posted gate names (`gate.run.id`), or
    None."""
    run = gate.get("run") if isinstance(gate, dict) else None
    return run.get("id") if isinstance(run, dict) else None


def _gate_event_of_run(ops, project_key, run_id):
    """The id of a gate event the board holds for the no-mistakes run
    `run_id`, as `(id, None)`; `(None, None)` when it holds none, and
    `(None, why)` when the read fails. The events list is read newest first,
    its `limit` doubled until the run's gate is found or the list is whole,
    so a gate far behind a busy project's newest events is still found."""
    limit, seen = _EVENTS_PAGE, -1
    while True:
        query = urllib.parse.urlencode({"project": project_key, "limit": limit})
        resp = ops.get(f"/api/v2/events?{query}") or {}
        if not resp.get("ok"):
            return None, str(resp.get("error") or "the board did not answer")
        events = [e for e in resp.get("events") or [] if isinstance(e, dict)]
        for event in events:
            if event.get("kind") == "gate" and run_id in (event.get("runId"),
                                                          _gate_run_id(event.get("gate"))):
                return event.get("id"), None
        if len(events) < limit or len(events) <= seen:
            return None, None
        limit, seen = limit * 2, len(events)


def approved_at_test_on_board(ops, project_dir, run_id):
    """Whether the board records the user's approval at the `test` step of
    the no-mistakes run `run_id`: an `approve` gate decision at that step for
    that run, read off the detail of one of the run's gate events, which
    carries every decision recorded for the run. Answers `(approved, why)`,
    `why` saying what could not be read, else None."""
    if not run_id:
        return False, None
    event_id, why = _gate_event_of_run(ops, ops.project_key(project_dir), run_id)
    if event_id is None:
        return False, why
    resp = ops.get(f"/api/v2/events/{urllib.parse.quote(str(event_id), safe='')}") or {}
    event = resp.get("event") if resp.get("ok") else None
    if not isinstance(event, dict):
        return False, str(resp.get("error") or "the board did not answer")
    return any(isinstance(d, dict) and d.get("action") == "approve"
               and d.get("step") == _TEST_STEP and d.get("runId") == run_id
               for d in event.get("decisions") or []), None


def drive_streamed(no_mistakes_path, project_dir, base, intent, recorded, *,
                   agent_id, label, ops, file, given=None):
    """Drive the gate's run (`GateDrive`) with the run streamed to the board
    (`GateStream`): its run identity opened at the first snapshot and removed
    on every exit, an interrupt (SIGINT/SIGTERM, raised as `RunAbandoned`)
    included, and the run's end sealed unless the run is left going or
    parked; an overridden run is sealed `passed` only when the gate accepts
    the override. `given` is the user's answer to the parked run, if any."""
    with _core.abandon_trap(agent_id) as trap:
        stream = GateStream(no_mistakes_path, project_dir, agent_id, label, intent,
                            ops, trap, file)
        try:
            end = GateDrive(no_mistakes_path, project_dir, recorded,
                            stream).drive(base, intent, given)
            if end.left is None:
                stream.seal(end.answer, override_accepted=(
                    end.error is None and not end.stopped and end.approved))
            return end
        finally:
            stream.close()


class GateDrive:
    """One drive of the gate's run, until it ends, is handed to the user, or
    its wait budget is spent. It never aborts the run.

    A run the branch already has going is reattached, starting from the
    stopping records `recorded(run_id)` answers for it, so a finding filed
    for it that nobody answered still stops the release; whatever `recorded`
    raises is raised before the run is reattached or answered.

    The gate answers a parked gate itself only when it lists only plain
    documentation findings (fix), and never repeats a fix that changed
    nothing. It never approves: any other gate, one listing no finding
    included, is left parked for the user. A run that ends
    `passed-with-override` counts as approved only on the user's approval at
    its `test` step: given in this drive, or recorded on the board.

    The budget (`release_gate_wait_ms`) bounds the total wait and is kept in
    whole milliseconds: every call on the run that ends at a gate or an
    outcome spends the time it really took (a monotonic clock), rounded to
    the millisecond, and one whose wait ran out spends the larger of that
    time and the whole wait it asked for, in one step. Each asks for the
    smaller of `RELEASE_GATE_WAIT_SECONDS` and the whole seconds left; with
    none left the run is left going. An answer that refuses makes the gate
    read `axi status`: while the run is still going, it is reattached and
    driven on. A refused answer gives way to that status whenever it knows
    the run, so the record lists the stages the run reached."""

    def __init__(self, no_mistakes_path, project_dir, recorded, stream):
        self.nm = no_mistakes_path
        self.project_dir = project_dir
        self.recorded = recorded
        self.stream = stream
        self.left_ms = int(_core.resolve_limit(RELEASE_GATE_WAIT_LIMIT))
        self.wait = _wait_for(self.left_ms)
        self.took = 0
        self.stopped = []
        self.asked = None
        self.fixed_steps = set()
        self.approved = False

    def drive(self, base, intent, given=None):
        """Start the run or reattach to it, or give the parked run the user's
        answer (`given`), then drive it on. Answers a `DriveEnd`. Raises
        `NoParkedRun` when the user's answer has no run to go to."""
        if given is None:
            code, answer, said, self.stopped = _start_or_reattach(
                self.nm, self.project_dir, base, intent, self._call, self._recorded,
                on_status=self.stream.saw)
            if code is None:
                return DriveEnd(answer, self.stopped, said)
        else:
            code, answer, said = self._give(given)
        for _round in range(RELEASE_GATE_MAX_ROUNDS):
            error = _answer_error(answer, code, said)
            status = {} if error is None else self._status()
            refused = self._settle_asked(answer, error, status)
            if refused is not None and (_run_parked(status) or not _run_known(status)):
                parked = status if _run_known(status) else refused.at
                self.stream.post(parked)
                return DriveEnd(parked, self.stopped, error, RELEASE_GATE_AWAITING)
            if error is not None and _run_active(status):
                self.left_ms -= max(self.took, self.wait * 1000)
                self.stream.answered(status, self.stopped)
                if not self._wait_left():
                    return DriveEnd(status, self.stopped, _BUDGET_SPENT, STAGE_RUNNING)
                code, answer, said = self._call("axi", "run")
                continue
            if _run_known(status):
                answer = status
            self.left_ms -= self.took
            self.stream.answered(answer, self.stopped)
            if error is not None or not isinstance(answer.get("gate"), dict):
                return self._ended(answer, error, said)
            self.stream.post(answer)
            respond = self._own_answer(answer)
            if respond is None:
                return DriveEnd(answer, self.stopped, None, RELEASE_GATE_AWAITING)
            if not self._wait_left():
                return DriveEnd(answer, self.stopped, _BUDGET_SPENT, STAGE_RUNNING)
            code, answer, said = self._send(answer, ["axi", "respond", *respond],
                                            gate_decision(respond, None))
        return DriveEnd(answer, self.stopped,
                        f"the run was still parking at a gate after "
                        f"{RELEASE_GATE_MAX_ROUNDS} answers; it is left "
                        f"active, never aborted")

    def _call(self, *argv):
        """A call on the run, waiting and streamed; the time it took is kept
        for the budget."""
        started = time.monotonic()
        reply = self.stream.call(*argv, *_wait_args(self.wait), observe=self._observe)
        self.took = round((time.monotonic() - started) * 1000)
        return reply

    def _observe(self, decoded):
        self.stream.streamed(decoded, self.stopped)

    def _status(self):
        return _gate_call(self.nm, self.project_dir, "axi", "status")[1]

    def _recorded(self, run_id):
        self.stopped = self.recorded(run_id)
        return self.stopped

    def _wait_left(self):
        """Set the next call's wait from the budget left; False when none is."""
        self.wait = _wait_for(self.left_ms)
        return self.wait > 0

    def _give(self, given):
        """Send the parked run the user's answer. A reply that names neither a
        gate nor an outcome gives way to the run's status."""
        status = self._status()
        if not _run_parked(status):
            raise NoParkedRun
        self.stream.saw(status)
        self._recorded(_status_run_id(status))
        code, answer, said = self._send(status, given.argv, given.decision, by_user=True)
        if (_answer_error(answer, code, said) is None and answer.get("outcome") is None
                and not isinstance(answer.get("gate"), dict)):
            status = self._status()
            answer = status if _run_known(status) else answer
        return code, answer, said

    def _send(self, at, argv, decision, *, by_user=False):
        """Send an answer to the run parked as `at` says."""
        step = at["gate"].get("step")
        self.asked = AskedAnswer({**decision, "step": step} if step else decision,
                                 _core.axi_run_id(at), at, by_user)
        if decision["action"] == "fix":
            self.fixed_steps.add(step)
        return self._call(*argv)

    def _settle_asked(self, reply, error, status):
        """Record the answer just sent, once no-mistakes took it; one the user
        gave also settles what it answers, so a stop filed for that finding
        goes. Answers the user's answer when no-mistakes refused it, else
        None."""
        asked, self.asked = self.asked, None
        if asked is None:
            return None
        accepted = asked.accepted(reply, error, status)
        self.stream.decided(asked.decision, asked.run_id, accepted)
        if not asked.by_user:
            return None
        if not accepted:
            return asked
        action, gate = asked.decision["action"], asked.at["gate"]
        shown = [str(f.get("id")) for f in _gate_findings(gate)]
        settled = asked.decision["findings"] if action == "answer" else shown
        self.stopped = [s for s in self.stopped
                        if s["id"] not in settled or s.get("step") != gate.get("step")]
        self.approved = self.approved or (action == "approve"
                                          and gate.get("step") == _TEST_STEP)
        return None

    def _own_answer(self, answer):
        """The respond the gate itself gives a parked gate, or None when the
        gate is the user's to answer."""
        gate = answer["gate"]
        listed = _gate_findings(gate)
        respond = gate_answer(listed)
        step = gate.get("step")
        if respond is None or step_findings_count(answer, step) > len(listed):
            return None
        changed_nothing = fix_changed_nothing(
            step_rounds(self.nm, self.project_dir, _core.axi_run_id(answer), step))
        if changed_nothing is None:
            changed_nothing = (step in self.fixed_steps
                               or gate.get("status") == _GATE_PAST_A_FIX)
        return None if changed_nothing else respond

    def _ended(self, answer, error, said):
        """The end of a run that is no longer going, or whose last answer
        cannot be driven on."""
        outcome = answer.get("outcome")
        if error is None and outcome is None:
            error = f"no-mistakes gave neither a gate nor an outcome: {said}"
        approved, unread = self.approved, None
        if error is None and outcome == RELEASE_GATE_OVERRIDDEN and not approved:
            approved, unread = approved_at_test_on_board(
                self.stream.ops, self.project_dir, _core.axi_run_id(answer))
        return DriveEnd(answer, self.stopped, error, None, approved, unread)


def bring_fixes_home(no_mistakes_path, project_dir, since):
    """Bring the run's fix commits onto the local branch with `axi sync
    --recover` (it pushes nothing). Answers `(fixes, error)`: every commit
    the branch gained since `since`, oldest first, by sha and subject."""
    code, answer, said = _gate_call(no_mistakes_path, project_dir,
                                    "axi", "sync", "--recover")
    error = _answer_error(answer, code, said)
    log = _gate_git(project_dir, "log", "--reverse", "--format=%H%x09%s",
                    f"{since}..HEAD") if since else None
    fixes = [{"sha": sha, "subject": subject}
             for sha, tab, subject in (line.partition("\t")
                                       for line in (log or "").splitlines())
             if tab]
    return fixes, (None if error is None
                   else f"bringing the run's fixes home was refused: {error}")


#: The gate's own stages after no-mistakes' steps, as the envelope's `steps`
#: name them, and the two statuses a stage ends with.
RELEASE_CHECKS_STEP = "release-checks"
VERIFICATION_STEP = "verification"
STAGE_PASSED = "passed"
STAGE_FAILED = "failed"

#: The table and key a project declares its own release check under, in its
#: `crucible.toml`; `{release}` in the command stands for the label.
RELEASE_TABLE = "release"
RELEASE_CHECK_KEY = "check"
RELEASE_LABEL_SLOT = "{release}"

#: The verb the verification runs, through the client the gate runs in.
VERIFICATION_VERB = "pre-merge-gate"

_DATED_HEADING_TAIL = re.compile(r" - \d{4}-\d{2}-\d{2}\s*")
_LINK_REFERENCE = re.compile(r"\[[^]]+\]: ")


def release_notes_refusal(changelog, label):
    """(PURE) Why `changelog` (CHANGELOG.md's text, or None when it has
    none) holds no dated `## [label] - YYYY-MM-DD` section with notes under
    it, or None when it does. The section is the first line beginning
    `## [label]`; its notes run to the next `## [` heading, link reference
    lines aside, as `scripts/release-notes.sh` reads them."""
    shape = f"a dated '## [{label}] - YYYY-MM-DD' heading with notes under it"
    if changelog is None:
        return f"CHANGELOG.md is not committed at HEAD; it must carry {shape}"
    lines = [line.replace("\r", "") for line in changelog.splitlines()]
    start = next((i for i, line in enumerate(lines)
                  if line.startswith(f"## [{label}]")), None)
    if start is None:
        return f"CHANGELOG.md at HEAD has no section for {label}; it must carry {shape}"
    if not _DATED_HEADING_TAIL.fullmatch(lines[start][len(f"## [{label}]"):]):
        return (f"CHANGELOG.md at HEAD has an undated heading for {label}: "
                f"'{lines[start]}'; it must carry {shape}")
    notes = []
    for line in lines[start + 1:]:
        if line.startswith("## ["):
            break
        if not _LINK_REFERENCE.match(line) and line.strip():
            notes.append(line)
    if not notes:
        return (f"CHANGELOG.md at HEAD has no notes under its {label} heading; "
                f"it must carry {shape}")
    return None


def declared_release_check(project_dir):
    """The project's declared `[release] check`, read from its own
    `crucible.toml` through the project-config reader, as `(command,
    refusal)`: `(None, None)` when the project declares none, and a refusal
    naming the file when the key holds anything but a command line. An
    install's file never declares a project's check."""
    path, table = _core._read_project_config(RELEASE_TABLE)
    own = os.path.join(project_dir, "crucible.toml")
    if table is None or os.path.realpath(path) != os.path.realpath(own):
        return None, None
    command = table.get(RELEASE_CHECK_KEY)
    if command is None:
        return None, None
    if not isinstance(command, str) or not command.strip():
        return None, (f"`[{RELEASE_TABLE}] {RELEASE_CHECK_KEY}` in {path} must be "
                      f"a command line, not {command!r}")
    return command, None


def run_release_check(project_dir, command, label):
    """Run the declared check once in the project directory, without a
    shell, `{release}` replaced by the label. Answers None when it exits 0,
    otherwise why it failed, with the command's own output on both
    streams."""
    try:
        argv = [token.replace(RELEASE_LABEL_SLOT, label)
                for token in shlex.split(command)]
    except ValueError as error:
        return f"the declared release check `{command}` is not a command line: {error}"
    if not argv:
        return f"the declared release check `{command}` names no command"
    try:
        done = subprocess.run(argv, cwd=project_dir, capture_output=True,
                              text=True, check=False)
    except OSError as error:
        return f"the declared release check `{command}` could not be run: {error}"
    if done.returncode == 0:
        return None
    output = "\n".join(text.strip() for text in (done.stdout, done.stderr)
                       if text and text.strip())
    return (f"the declared release check `{shlex.join(argv)}` exited "
            f"{done.returncode}: {output or '(no output)'}")


def release_checks_stage(project_dir, label):
    """Stage `release-checks`: the CHANGELOG as committed at HEAD, then the
    project's declared check. Answers its `{step, status, detail}` entry."""
    changelog = _gate_git(project_dir, "show", "HEAD:CHANGELOG.md")
    failure = release_notes_refusal(changelog, label)
    detail = None
    if failure is None:
        command, failure = declared_release_check(project_dir)
        if failure is None and command is None:
            detail = ("no release check is declared (`[release] check` in "
                      "crucible.toml); the CHANGELOG alone was checked")
        elif failure is None:
            failure = run_release_check(project_dir, command, label)
    return _stage(RELEASE_CHECKS_STEP, failure, detail)


def _stage(step, failure, detail=None):
    entry = {"step": step, "status": STAGE_FAILED if failure else STAGE_PASSED}
    if failure or detail:
        entry["detail"] = failure or detail
    return entry


def run_client_verb(client_main, argv):
    """Run one verb through the invoking client's own `main`, in this
    process, as `(exit code, the envelope it emitted)`: the client parses
    `argv` and dispatches it exactly as on its command line, and the document
    it puts on stdout is read here rather than printed."""
    buffer = io.StringIO()
    saved = sys.argv
    sys.argv = [saved[0] if saved else "crucible", *argv]
    try:
        with contextlib.redirect_stdout(buffer):
            try:
                code = client_main()
            except SystemExit as done:
                code = done.code
    finally:
        sys.argv = saved
    if code is None:
        code = 0
    elif not isinstance(code, int):
        code = 1
    return code, _core._suite_envelope(buffer.getvalue())


def verification_failure(code, envelope):
    """(PURE) Why a `pre-merge-gate` run did not pass, naming its red
    suites, or None when it passed."""
    envelope = envelope if isinstance(envelope, dict) else {}
    if code == 0 and envelope.get("ok") is True:
        return None
    red = [row.get("suite") for row in envelope.get("suites") or []
           if isinstance(row, dict) and row.get("outcome") == _core.GATE_OUTCOME_FAIL]
    if red:
        return f"the full {VERIFICATION_VERB} has red suites: {', '.join(map(str, red))}"
    said = envelope.get("error") or envelope.get("stage")
    return (f"the full {VERIFICATION_VERB} did not pass (exit {code})"
            + (f": {said}" if said else ""))


def verification_stage(client_main, project_dir, label, agent_id):
    """Stage `verification`: one full `pre-merge-gate --release <label>`
    through the invoking client, under the gate's own agent, never scoped.
    Answers its `{step, status, detail}` entry."""
    argv = [VERIFICATION_VERB, "--release", label, "--project-dir", project_dir]
    if agent_id:
        argv += ["--agent", agent_id]
    code, envelope = run_client_verb(client_main, argv)
    return _stage(VERIFICATION_STEP, verification_failure(code, envelope))


def _gate_stop_help(label):
    """The help of a stopped gate: a stopping finding becomes a release-fix
    CR, and the gate is re-run once it lands."""
    return [
        "a stopping finding the user rules on becomes a release-fix CR on "
        "the release branch",
        f"once it lands, {RELEASE_GATE_VERB} --release {label} --agent <agentId>"]


def _gate_answer_help(label, findings):
    """(PURE) The commands that answer a gate parked for the user: one per
    open review question, since no-mistakes takes no respond while one is
    open; otherwise the three responds, the fix naming no findings when the
    gate lists none."""
    command = f"{RELEASE_GATE_VERB} --release {label}"
    questions = [f["id"] for f in findings if is_question(f)]
    if questions:
        return [f"{command} --answer {fid} --text <the user's answer> --agent <agentId>"
                for fid in questions]
    ids = ",".join(f["id"] for f in findings if f["id"])
    chosen = f"--findings {ids} [--ignore <ids>] " if ids else ""
    return [f"{command} --respond approve --agent <agentId>",
            f"{command} --respond fix {chosen}[--instructions <text>] --agent <agentId>",
            f"{command} --respond skip --agent <agentId>"]


def _timed(stage, *args):
    """Run one of the gate's own stages: its entry, and how long it took in
    whole milliseconds."""
    start = time.monotonic()
    entry = stage(*args)
    return entry, max(0, round((time.monotonic() - start) * 1000))


def stage_record(entry, duration_ms=None):
    """(PURE) A stage entry of the envelope as the gate's record lists it."""
    record = {"stage": entry["step"], "status": entry["status"]}
    if duration_ms is not None:
        record["durationMs"] = duration_ms
    if entry.get("detail"):
        record["detail"] = entry["detail"]
    return record


def release_stages(project_dir, label, agent_id, client_main, report=None):
    """Stages 7 and 8, run in order once no-mistakes' run passed and its
    fixes are home. Answers `(entries, error, help, record)`: the entry of
    each stage that ran, and, when one failed, the stop naming it, and the
    stages as the gate's record lists them, each timed. `report`, when
    given, is told the record's stages after stage 7 and as stage 8 starts.
    Neither stage commits or pushes."""
    checks, took = _timed(release_checks_stage, project_dir, label)
    entries, record = [checks], [stage_record(checks, took)]
    if report is not None:
        report(record)
    if checks["status"] == STAGE_PASSED:
        if report is not None:
            report([*record, {"stage": VERIFICATION_STEP, "status": STAGE_RUNNING}])
        verified, took = _timed(verification_stage, client_main, project_dir,
                                label, agent_id)
        entries.append(verified)
        record.append(stage_record(verified, took))
    last = entries[-1]
    if last["status"] == STAGE_PASSED:
        return entries, None, None, record
    error = f"the gate stopped at its {last['step']} stage: {last['detail']}"
    return entries, error, [f"{last['step']}: {last['detail']}",
                            *_gate_stop_help(label)], record


#: The milestone type the gate files its record under, and the outcomes the
#: record ends with.
RELEASE_GATE_MILESTONE = "release-gate"
RECORD_STOPPED = "stopped"
STAGE_RUNNING = "running"
RELEASE_GATE_NOT_FILED_CODE = "release-gate-not-filed"

#: No-mistakes' steps the record lists (push, pr and ci never), and how a
#: step's status reads there; a step still pending is not listed, and any
#: other status is a step in progress.
_RECORD_STEPS = ("intent", "rebase", "review", "test", "document", "lint")
_RECORD_STEP_STATUS = {"completed": STAGE_PASSED, "skipped": "skipped",
                       "failed": STAGE_FAILED}
_STEP_NOT_REACHED = "pending"


def pipeline_record(run):
    """(PURE) No-mistakes' stages a run reached, in order, as the record
    lists them, each keeping the run's `duration_ms` as `durationMs`."""
    stages = []
    for step in run.get("steps") or []:
        if (not isinstance(step, dict) or step.get("step") not in _RECORD_STEPS
                or step.get("status") == _STEP_NOT_REACHED):
            continue
        entry = {"stage": step["step"],
                 "status": _RECORD_STEP_STATUS.get(str(step.get("status")), STAGE_RUNNING)}
        took = step.get("duration_ms")
        if isinstance(took, int) and not isinstance(took, bool) and took >= 0:
            entry["durationMs"] = took
        stages.append(entry)
    return stages


def gate_record(gate_run, base, tag, answer, stopped, fixes, own, outcome,
                head=None):
    """(PURE) One full snapshot of a gate run: its base, the commit it is
    filed on (`head`), the no-mistakes run and the stages it reached, then
    the gate's `own` stages, its fixes, its stopping findings and its
    `outcome`."""
    run = answer.get("run") if isinstance(answer.get("run"), dict) else {}
    record = {"gateRun": gate_run, "base": base}
    if tag:
        record["baseTag"] = tag
    if head:
        record["head"] = head
    if isinstance(run.get("id"), str) and run["id"]:
        record["noMistakesRun"] = run["id"]
    record.update(outcome=outcome, stages=[*pipeline_record(run), *own],
                  fixes=list(fixes), stopped=list(stopped))
    return record


def file_gate_record(ops, project_dir, agent_id, label, record, warnings):
    """File one snapshot as a `release-gate` milestone under the release. A
    filing the board refuses or cannot be reached for adds a warning to
    `warnings` (once per reason); the gate goes on."""
    resp = _core.post_milestone(ops.project_key(project_dir), agent_id,
                                RELEASE_GATE_MILESTONE, ops.post, label=label,
                                extra={"releaseGate": record})
    if resp.get("ok"):
        return
    why = _core._board_error_sentence(str(resp.get("error") or "the board did not answer"))
    warning = {"code": RELEASE_GATE_NOT_FILED_CODE,
               "detail": (f"the {RELEASE_GATE_MILESTONE} record of {label} was not "
                          f"filed on the board, and the gate went on ({why})")}
    if warning not in warnings:
        warnings.append(warning)


def gate_fields(end, home_error, fixes, label):
    """The envelope fields of the gate's run (`end`, a `DriveEnd`): its id,
    outcome and steps, its fixes and its stopping findings; and, unless
    nothing stopped and the run passed, an `error` and a `help`. An overridden
    run passes only on the user's approval at its `test` step on record; a
    record that could not be read refuses it, and says so. A run left `running`
    answers that outcome, and its help is to run the gate again; one left
    `awaiting` lists the parked gate's findings and the commands that answer
    them."""
    answer, stopped = end.answer, end.stopped
    error = end.error or home_error
    run = answer.get("run") if isinstance(answer.get("run"), dict) else {}
    outcome = end.left or answer.get("outcome")
    fields = {"run": run.get("id"), "outcome": outcome,
              "steps": [{"step": s.get("step"), "status": s.get("status")}
                        for s in run.get("steps") or [] if isinstance(s, dict)],
              "fixes": fixes, "stopped": stopped}
    if end.left == RELEASE_GATE_AWAITING:
        findings = posted_findings(answer) or []
        fields["findings"] = findings
        fields["gate"] = parked_gate_said(answer)
        fields["error"] = error or (
            "the run is parked for the user to answer: "
            + ", ".join(f["id"] or f["description"] for f in findings))
        fields["help"] = _gate_answer_help(label, findings)
        return fields
    if end.left is not None:
        fields["error"] = error
        fields["help"] = [f"{RELEASE_GATE_VERB} --release {label} --agent <agentId> "
                          f"— reattaches the run and waits it out again"]
        return fields
    passed = (outcome == RELEASE_GATE_PASSED
              or (outcome == RELEASE_GATE_OVERRIDDEN and end.approved))
    if error is None and not stopped and passed:
        return fields
    fields["error"] = error if error is not None else _ended_refusal(end, outcome)
    fields["help"] = _gate_stop_help(label)
    return fields


def _ended_refusal(end, outcome):
    """(PURE) Why the gate refuses a run that ended without an error: the
    findings nobody answered, an override without the user's approval at its
    `test` step on record (saying so when the record could not be read), or
    the outcome no-mistakes gave."""
    if end.stopped:
        return ("the gate stopped on findings nobody has answered: "
                + ", ".join(f"{s['id']} ({s['step']})" for s in end.stopped))
    if outcome == RELEASE_GATE_OVERRIDDEN:
        return (f"no-mistakes ended the run {outcome}, and the user's approval at its "
                f"{_TEST_STEP} step is not on record, so the gate refuses the override"
                + (f": the board's record of the run's decisions could not be read "
                   f"({end.unread})" if end.unread else ""))
    return f"no-mistakes did not pass the release: outcome {outcome or 'none'}"


def gate_stopped_at(record):
    """(PURE) Where a snapshot stopped: its first `failed` stage, else its
    first stopping finding's `step`; None when there is neither."""
    for stage in record.get("stages") or []:
        if isinstance(stage, dict) and stage.get("status") == STAGE_FAILED:
            return stage.get("stage")
    for finding in record.get("stopped") or []:
        if isinstance(finding, dict) and finding.get("step"):
            return finding["step"]
    return None


def gate_status_fields(label, milestone):
    """(PURE) The status answer of the newest `release-gate` milestone: the
    release, its run, outcome and head, where it stopped (only when it did)
    and when it was filed."""
    record = milestone.get("releaseGate") if isinstance(milestone.get("releaseGate"), dict) else {}
    fields = {"release": label, "gateRun": record.get("gateRun"),
              "outcome": record.get("outcome"), "head": record.get("head")}
    stopped_at = gate_stopped_at(record)
    if stopped_at is not None:
        fields["stoppedAt"] = stopped_at
    fields["filedAt"] = milestone.get("timestamp")
    return fields


def read_gate_records(ops, project_dir, label):
    """The release's `release-gate` milestones, newest first, as
    `(milestones, None)`; `(None, resp)` when the board refuses the read or
    never answers it."""
    query = urllib.parse.urlencode({"type": RELEASE_GATE_MILESTONE, "label": label})
    resp = ops.get(f"/api/v2/projects/{ops.project_key(project_dir)}/milestones?{query}") or {}
    if not resp.get("ok"):
        return None, resp
    return [m for m in resp.get("milestones") or [] if isinstance(m, dict)], None


def gate_records_unread(ops, label, resp):
    """What a failed read of the release's `release-gate` records says."""
    return (f"could not read the {RELEASE_GATE_MILESTONE} records of {label} "
            f"from the board at {ops.base_url}: {resp.get('error')}")


def recorded_stops(milestones, run_id):
    """(PURE) The stopping records of the newest snapshot filed for the
    no-mistakes run `run_id` (`milestones` newest first); [] when none was
    filed for it."""
    for milestone in milestones:
        record = milestone.get("releaseGate")
        if (run_id is not None and isinstance(record, dict)
                and record.get("noMistakesRun") == run_id):
            return [dict(s, id=str(s["id"])) for s in record.get("stopped") or []
                    if isinstance(s, dict) and s.get("id") is not None]
    return []


class GateRecordsUnread(Exception):
    """The board did not answer the release's `release-gate` records, so the
    findings already filed for a run to reattach are unknown; `resp` is the
    failed read."""

    def __init__(self, resp):
        super().__init__(str(resp.get("error")))
        self.resp = resp


def gate_status(label, project_dir, ops, emit):
    """`release-gate --status`: read the release's `release-gate` records
    (newest first) and answer the newest run's newest snapshot, running
    nothing. Exit 0 whatever its outcome; no record, or a read the board
    refuses or never answers, is ok: false and exit 1."""
    milestones, resp = read_gate_records(ops, project_dir, label)
    if milestones is None:
        return _core._history_refusal(
            RELEASE_GATE_VERB, emit, ops, project_dir,
            gate_records_unread(ops, label, resp),
            _core.server_failure_help(resp) or [
                (f"check the Crucible server is running / reachable at "
                 f"{ops.base_url}")])
    newest = next(iter(milestones), None)
    if newest is None:
        return _core._history_refusal(
            RELEASE_GATE_VERB, emit, ops, project_dir,
            f"no release gate has run for {label}: the board holds no "
            f"{RELEASE_GATE_MILESTONE} record of it",
            [f"{RELEASE_GATE_VERB} --release {label} --agent <agentId>"])
    fields = gate_status_fields(label, newest)
    emit(RELEASE_GATE_VERB, True, fields, ops.context(project_dir), [],
         f"{RELEASE_GATE_VERB}: ok=True release={label} "
         f"outcome={fields['outcome']} head={fields['head']}")
    return 0


def _status_answer_refusal(label, answering, project_dir, ops, emit):
    """Refuse `--status` given with the answer flags `answering`: a status
    read answers nothing, so nothing is sent to no-mistakes or read from the
    board. The help names the status read and the two ways to answer."""
    command = f"{RELEASE_GATE_VERB} --release {label}"
    return _core._history_refusal(
        RELEASE_GATE_VERB, emit, ops, project_dir,
        f"{RELEASE_GATE_STATUS_FLAG} reads the last gate result and answers nothing, "
        f"so it does not take {', '.join(answering)}; nothing was sent or read",
        [f"{command} {RELEASE_GATE_STATUS_FLAG}",
         f"{command} --respond approve|fix|skip [--findings <ids>] [--ignore <ids>] "
         f"[--instructions <text>] --agent <agentId>",
         f"{command} --answer <question-id> --text <answer> --agent <agentId>"])


def cmd_release_gate(args, project_dir, ops, *, client_main=None):
    """Gate `--release`'s branch with no-mistakes, measured from the
    project's production branch.

    The refusals come first, before any run (ok: false, exit 1): off the
    release branch; origin's production branch and tags failing to fetch;
    origin's production tip, as just fetched, not carrying the newest release
    tag; no-mistakes missing or older than the version needed; no
    `no-mistakes` remote. Then it builds the intent from the board's history
    and the CHANGELOG, starts the run with push, pr and ci skipped (or
    reattaches the branch's active run, or recovers a finished one's commits
    first), drives it to its end, and brings its fix commits home. A gate
    only the user may answer is handed over: the run is left parked, nothing
    is brought home, the record is filed `running`, and the envelope answers
    outcome `awaiting` with the findings. `--respond` and `--answer` give the
    parked run the user's answer and drive it on; they start no run. A run
    still going once the gate's wait budget (`release_gate_wait_ms`) is spent
    is left running: nothing is brought home, the record is filed `running`,
    and the envelope answers outcome `running` (ok: false, exit 1) with the
    gate's own re-run as its help.

    When nothing stopped and the run passed, two more stages run, committing
    and pushing nothing (`release_stages`): `release-checks`, the CHANGELOG at
    HEAD and then the project's declared `[release] check`; and, once they
    pass, `verification`, one full `pre-merge-gate --release` run through
    `client_main`, the invoking client's own entry point, under the gate's
    agent. Each stage that ran is appended to `steps`. The envelope states
    the release, branch, base and its tag, the run's id, outcome and steps,
    the fixes and the stopping findings; it is ok only when every stage
    passed, and a stop names its stage. Every snapshot it files names the
    commit it was filed on; `--status` runs nothing and answers the last
    one (`gate_status`)."""
    emit = _core._status_emitter(args, ops)
    if getattr(args, "status", False):
        answering = [flag for flag in _ANSWER_FLAGS
                     if getattr(args, flag.removeprefix("--"), None) is not None]
        if answering:
            return _status_answer_refusal(args.release, answering, project_dir, ops, emit)
        return gate_status(args.release, project_dir, ops, emit)
    agent_id = ops.agent_id(args)
    label = args.release

    def refuse(error, help_steps):
        return _core._history_refusal(RELEASE_GATE_VERB, emit, ops, project_dir,
                                      error, help_steps)

    try:
        given = user_answer(args)
    except ValueError as unwhole:
        return refuse(str(unwhole), [f"{RELEASE_GATE_VERB} --help"])
    expected = release_branch_name(project_dir, label)
    branch = _gate_git(project_dir, "rev-parse", "--abbrev-ref", "HEAD")
    if branch != expected:
        return refuse(f"the gate runs on the release branch {expected}, not "
                      f"on {branch or 'no branch'}",
                      [f"git checkout {expected}, then "
                       f"{RELEASE_GATE_VERB} --release {label} --agent <agentId>"])
    base = production_branch_name(project_dir)
    fetch_refusal = _fetch_refusal(project_dir, base)
    if fetch_refusal is not None:
        return refuse(*fetch_refusal)
    tag = newest_release_tag(project_dir)
    no_mistakes_path = shutil.which(RELEASE_GATE_TOOL)
    refusal = _pre_run_refusal(project_dir, label, base, tag, no_mistakes_path)
    if refusal is not None:
        return refuse(*refusal)

    cr_lines, failed = _gate_cr_lines(ops, project_dir, label)
    if failed is not None:
        return _gate_read_refusal(emit, ops, project_dir, *failed)
    intent = build_gate_intent(label, base, tag, cr_lines,
                               changelog_section(project_dir, label))
    since = _gate_git(project_dir, "rev-parse", "HEAD")
    gate_run, warnings = uuid.uuid4().hex, []

    def file(answer, stopped, fixes, own, outcome=STAGE_RUNNING):
        file_gate_record(ops, project_dir, agent_id, label,
                         gate_record(gate_run, base, tag, answer, stopped, fixes,
                                     own, outcome,
                                     _gate_git(project_dir, "rev-parse", "HEAD")),
                         warnings)

    def recorded(run_id):
        milestones, resp = read_gate_records(ops, project_dir, label)
        if milestones is None:
            raise GateRecordsUnread(resp)
        return recorded_stops(milestones, run_id)

    try:
        end = drive_streamed(
            no_mistakes_path, project_dir, base, intent, recorded,
            agent_id=agent_id, label=label, ops=ops, file=file, given=given)
    except NoParkedRun:
        return refuse(f"no run of {branch} is parked for an answer; nothing was sent",
                      [f"{RELEASE_GATE_VERB} --release {label} --agent <agentId>"])
    except GateRecordsUnread as unread:
        return refuse(gate_records_unread(ops, label, unread.resp)
                      + "; the branch's active run is left going, not reattached",
                      [f"{RELEASE_GATE_VERB} --release {label} --agent <agentId>"])
    except _core.RunAbandoned as abandoned:
        signame = signal.Signals(abandoned.signum).name
        refuse(f"{signame} interrupted the gate; its run identity was removed, "
               f"and the run is left going, never aborted",
               [f"{RELEASE_GATE_VERB} --release {label} --agent <agentId> "
                f"— reattaches the run"])
        return 128 + abandoned.signum
    answer, stopped = end.answer, end.stopped
    fixes, home_error = ([], None) if end.left else bring_fixes_home(
        no_mistakes_path, project_dir, since)
    fields = {"release": label, "branch": branch, "base": base, "baseTag": tag,
              **gate_fields(end, home_error, fixes, label)}
    own = []
    if "error" not in fields:
        entries, stage_error, stage_help, own = release_stages(
            project_dir, label, agent_id, client_main,
            report=lambda stages: file(answer, stopped, fixes, stages))
        fields["steps"] = [*fields["steps"], *entries]
        if stage_error is not None:
            fields["error"], fields["help"] = stage_error, stage_help
    outcome = fields["outcome"]
    ok = "error" not in fields
    file(answer, stopped, fixes, own,
         STAGE_RUNNING if end.left else RELEASE_GATE_PASSED if ok else RECORD_STOPPED)
    emit(RELEASE_GATE_VERB, ok, fields,
         ops.context(project_dir, agent_id=agent_id), warnings,
         f"{RELEASE_GATE_VERB}: ok={ok} release={label} base={base} "
         f"outcome={outcome} stopped={len(stopped)} fixes={len(fixes)}")
    return 0 if ok else 1
