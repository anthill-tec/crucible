"""Plain helpers for the `release-gate` client suites: a scratch git-flow
project with its origin and its `no-mistakes` remote, a recording double of
`no-mistakes` on `PATH`, the scripted board the gate reads its release from,
and the per-client drive.

    release-gate --release X.Y.Z --agent <id>

The real `no-mistakes` is never run. The double is a script named
`no-mistakes` in a directory of its own, put first on a `PATH` from which
every directory holding another `no-mistakes` is removed. Each call appends
one JSON line to its log: the argv, the working directory, whatever arrived
on stdin, and the content of the file `--intent-file` names, read at call
time. It answers only what it is scripted to:

- `--version`: the installed tool's own shape,
  `no-mistakes version v<X.Y.Z> (<sha>) <iso-time>`, with the version the
  test installs;
- `axi status`: the "no runs yet" answer no-mistakes v1.106.1 gave on a
  fresh repository (`test-reports/work/scratch/nm_tag_base_probe.out`);
- `axi run`: a completed run whose outcome is `passed`, with no finding and
  push, pr and ci skipped, in the shape the push-off probe recorded
  (`nm_push_off_probe.out`);
- `axi sync --recover`: custody returned, nothing moved (the same probe's
  recover answer);
- anything else: an `error:` and exit 1.

On every `axi run`, scripted or not, it first submits the checked-out
branch to the project's `no-mistakes` remote, as the real `axi run` does
(the real drive left the branch there): a real `git push` to the gate's
bare repository. It never pushes to origin.

A scripted drive. When a test writes the double's state file (through
`ScriptedGateCase.drive_scripted`), the double plays a whole run instead,
in the shapes no-mistakes v1.106.1 gave on the probes
(`nm_drive_probe2.out`, `nm_ignore_probe.out`, `nm_push_off_probe.out`,
`nm_gate_payload_probe.out`):

- each `axi run` or `axi respond` answers the next scripted answer, in
  order: a parked gate, a fix-review gate, or the ended run with its
  `outcome:`; past the last one it answers the real "no active run to
  respond to" error. A scripted answer may say how many seconds it
  `takes`: the double adds them to the state's `clock`, which a
  `ScriptedClock` reads, so no test waits for real;
- `axi status` answers the run as it stands: the status scripted with the
  last answer, else the last answer given, or the scripted starting status
  (no runs, an active run or a terminal one);
- a scripted answer may carry `ladders` (`holding`): the call then holds,
  and each `axi status` meanwhile answers the next ladder, until every one
  has been read (or `LADDER_HOLD_CAP_SECONDS` passed), as a long step reads
  while `axi run --wait` waits;
- a run parked at a gate stays parked until an answer it takes: `axi run`
  answers that gate again. `axi answer` answers an open review question, and
  is refused for any other id; `axi respond` is refused while a question is
  open, and its `--action fix` unless it lists every finding shown. Both are
  refused with no gate open. A refused call plays nothing;
- `axi rounds --run <id> --step <step> --json` answers the step's rounds as
  the played answers made them: the first parking is the `initial` round, and
  each fix sent adds an `auto_fix` round, whose `fix_summary` says whether it
  changed anything (`answer(..., changed=False)` scripts one that did not).
  The newest round lists the findings the gate shows, and every status and
  answer counts them on the step's row;
- `axi sync --recover` is refused while the run is active, as measured;
  once it has ended, and when the run preserved a fix, it brings the fix
  commit onto the local branch as a real fast-forward from the gate's own
  clone, and answers custody returned. It pushes nothing.

Every call also logs the project's HEAD at the time of the call.
"""

import contextlib
import json
import operator
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from unittest import mock

from tests.client import CLIENT_SOURCE_DIR
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    PROJECT_KEY,
    ReleaseStartCase,
    ScriptedBoard,
)
from tests.client.client_fleet_envelope_census_helpers import declare_and_require_board
from tests.client.live_run_harness import (
    ENV_KEYS_TO_SCRUB,
    INGEST_PATHS,
    RecordingBoard,
)
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    _load_module_by_path,
    _run_main,
)

VERB = "release-gate"
AGENT = "release-gate-under-test"
RELEASE = "0.3.0"
PREVIOUS_TAG = "0.2.0"
OLDER_TAG = "0.1.0"
NEEDED_VERSION = "1.106.1"
NO_MISTAKES = "no-mistakes"

HISTORY_PATH = f"/api/v2/projects/{PROJECT_KEY}/history"
PLANS_PATH = f"/api/v2/projects/{PROJECT_KEY}/plans"
QUEUE_PATH = f"/api/v2/projects/{PROJECT_KEY}/queue"
PROPOSALS_PATH = f"/api/v2/projects/{PROJECT_KEY}/release-proposals"
#: The project's milestone read, by type and label.
PROJECT_MILESTONES_PATH = f"/api/v2/projects/{PROJECT_KEY}/milestones"

#: The CRs the board's history lists completed for the release, and their
#: titles. Each title carries a word found nowhere else in the fixture.
RELEASE_CRS = {
    "CR-GATE-1": "The sprocket widens to the whole release",
    "CR-GATE-2": "A lantern answers in its own envelope",
}

#: A CR the previous release completed: never this release's.
PREVIOUS_CR = ("CR-GATE-0", "The teapot whistles at the old release")

CHANGELOG_RELEASE_BODY = (
    "### Added\n"
    "\n"
    "- The gate reviews the whole release against the last one (marmalade).\n"
    "- A second line, with `code`, punctuation; and a trailing clause.\n"
    "\n"
    "### Fixed\n"
    "\n"
    "- The lantern no longer flickers under a long wait (quokka).\n"
)
CHANGELOG_UNRELEASED_WORD = "zeppelin"
CHANGELOG_PREVIOUS_WORD = "harpsichord"
CHANGELOG = (
    "# Changelog\n"
    "\n"
    "## [Unreleased]\n"
    "\n"
    f"- An unreleased line about the {CHANGELOG_UNRELEASED_WORD}.\n"
    "\n"
    f"## [{RELEASE}] - 2026-12-20\n"
    "\n"
    f"{CHANGELOG_RELEASE_BODY}"
    "\n"
    f"## [{PREVIOUS_TAG}] - 2026-11-01\n"
    "\n"
    "### Changed\n"
    "\n"
    f"- An old line about the {CHANGELOG_PREVIOUS_WORD}.\n"
)

_STATUS_NO_RUNS = (
    "current_branch: {branch}\n"
    "runs_on_current_branch: 0\n"
    "runs: 0 runs yet in this repository\n"
)

_RUN_PASSED = (
    "run:\n"
    "  id: \"01M9VEXWRQ4WW87EPVKAHC7R70\"\n"
    "  branch: {branch}\n"
    "  status: completed\n"
    "  head: {short}\n"
    "  head_sha: {head}\n"
    "  verification_plan: none\n"
    "  findings: 0\n"
    "  steps[9]{{step,status,findings,duration_ms}}:\n"
    "    intent,completed,0,3\n"
    "    rebase,completed,0,39\n"
    "    review,completed,0,55383\n"
    "    test,completed,0,20871\n"
    "    document,completed,0,13392\n"
    "    lint,completed,0,12\n"
    "    push,skipped,0,0\n"
    "    pr,skipped,0,0\n"
    "    ci,skipped,0,0\n"
    "outcome: passed\n"
)

_RECOVER_RETURNED = (
    "branch_sync:\n"
    "  state: user_owned\n"
    "  changed: false\n"
    "  local:\n"
    "    branch: {branch}\n"
    "    head: {head}\n"
    "    clean: true\n"
    "  relation: equal\n"
    "  safety: custody_returned\n"
    "  pr_state: none\n"
    "  next_action:\n"
    "    code: run_pipeline\n"
    "    command: \"no-mistakes axi run --intent \\\"<what the user set out to accomplish>\\\"\"\n"
)

_RECOVER_BLOCKED_ACTIVE = (
    "branch_sync:\n"
    "  state: pipeline_owned\n"
    "  changed: false\n"
    "  local:\n"
    "    branch: {branch}\n"
    "    head: {head}\n"
    "    clean: true\n"
    "  relation: equal\n"
    "  safety: blocked_recover_run_active\n"
    "  pr_state: none\n"
    "  note: the run that owns this branch is still active; drive it to completion or "
    "abort it first; no files or refs were changed\n"
    "error: the run that owns this branch is still active; drive it to completion or "
    "abort it first; no files or refs were changed\n"
)

_NO_ACTIVE_RUN = (
    "error: no active run to respond to\n"
    "help[1]: \"Run `no-mistakes axi run --intent \\\"...\\\"` to start one\"\n"
)

#: What no-mistakes says when it refuses an answer: a respond while a review
#: question is open, a fix that leaves findings out, an unknown question.
QUESTION_OPEN_ERROR = "an open review question requires axi answer"
FINDINGS_LEFT_OUT_ERROR = "every finding must be listed in --findings or --ignore, missing"
NO_SUCH_QUESTION_ERROR = "no open review question"

#: How no-mistakes sums up a fix round.
CHANGES_APPLIED = "changes applied"
NO_CHANGES_APPLIED = "no changes applied"

_DOUBLE = '''#!{python}
"""A recording double of no-mistakes for the release-gate suites."""
import contextlib, fcntl, json, os, re, select, subprocess, sys, time

LOG = {log!r}
STATE = {state!r}
HOLD_CAP_SECONDS = {hold_cap!r}
VERSION = {version!r}
STATUS = {status!r}
RUN = {run!r}
RECOVER = {recover!r}
RECOVER_BLOCKED = {recover_blocked!r}
NO_ACTIVE_RUN = {no_active_run!r}
QUESTION_OPEN = {question_open!r}
FINDINGS_LEFT_OUT = {findings_left_out!r}
NO_SUCH_QUESTION = {no_such_question!r}
CHANGES_APPLIED = {changes_applied!r}
NO_CHANGES_APPLIED = {no_changes_applied!r}


def stdin_text():
    try:
        ready, _, _ = select.select([sys.stdin], [], [], 0.2)
    except (OSError, ValueError):
        return ""
    if not ready:
        return ""
    try:
        os.set_blocking(sys.stdin.fileno(), False)
        return sys.stdin.read() or ""
    except (OSError, ValueError, TypeError):
        return ""


def intent_text(argv):
    path = None
    for i, arg in enumerate(argv):
        if arg == "--intent-file" and i + 1 < len(argv):
            path = argv[i + 1]
        elif arg.startswith("--intent-file="):
            path = arg.split("=", 1)[1]
    if path is None:
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    except OSError as exc:
        return "<unreadable: %s>" % exc


def git(*args):
    done = subprocess.run(["git", *args], capture_output=True, text=True)
    return done.stdout.strip() if done.returncode == 0 else ""


def load_state():
    try:
        with open(STATE, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def save_state(state):
    staged = STATE + ".next"
    with open(staged, "w", encoding="utf-8") as fh:
        json.dump(state, fh)
    os.replace(staged, STATE)


@contextlib.contextmanager
def locked():
    with open(STATE + ".lock", "a", encoding="utf-8") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def hold(ladders):
    with locked():
        state = load_state()
        state["holding"] = ladders
        state["served"] = 0
        save_state(state)
    deadline = time.monotonic() + HOLD_CAP_SECONDS
    while time.monotonic() < deadline:
        time.sleep(0.02)
        with locked():
            state = load_state() or {{}}
        if state.get("served", 0) >= len(ladders):
            break
    with locked():
        state = load_state()
        state.pop("holding", None)
        state.pop("served", None)
        save_state(state)


def status_now(state):
    holding = state.get("holding")
    if not holding:
        current = state.get("current")
        return current if current is not None else state["status"]
    served = state.get("served", 0)
    state["served"] = served + 1
    save_state(state)
    return holding[min(served, len(holding) - 1)]


def flag(name):
    for i, arg in enumerate(argv):
        if arg == name and i + 1 < len(argv):
            return argv[i + 1]
        if arg.startswith(name + "="):
            return arg.split("=", 1)[1]
    return None


def ids_in(name):
    return [part for part in (flag(name) or "").split(",") if part]


def refusal(gate):
    """What no-mistakes says of an answer the open gate does not take."""
    shown = [f["id"] for f in gate["findings"]]
    questions = [fid for fid in shown if fid.startswith("question-")]
    if argv[1] == "answer":
        asked = flag("--question")
        if asked not in questions or not flag("--answer"):
            return NO_SUCH_QUESTION + " " + str(asked)
        return None
    if questions:
        return QUESTION_OPEN
    if flag("--action") == "fix":
        listed = ids_in("--findings") + ids_in("--ignore")
        left_out = [fid for fid in shown if fid not in listed]
        if left_out:
            return FINDINGS_LEFT_OUT + " " + ",".join(left_out)
    return None


def a_round(number, trigger, findings, summary):
    return {{"round": number, "trigger": trigger, "selected_finding_ids": None,
            "fix_summary": summary,
            "findings": [dict(f, line=1) for f in findings]}}


def note_rounds(state, answer, before):
    """Bring the run's rounds up to what `answer` leaves it at; `before` is
    the gate the call answered, None for one that found no gate open."""
    seen = answer["seen"]
    gate = seen["gate"]
    rounds = state["rounds"]
    if answer.get("code", 0) and gate and gate == before:
        return
    if argv[1] == "respond" and before and flag("--action") == "fix":
        state["fixing"] = before["step"]
        if rounds.get(before["step"]):
            rounds[before["step"]][-1]["selected_finding_ids"] = ids_in("--findings")
    if answer["active"] and gate is None:
        return
    held = (gate["findings"] + answer.get("cut", [])) if gate else []
    fixed = state.pop("fixing", None)
    if fixed is not None:
        listed = rounds.setdefault(fixed, [])
        left = held if gate and gate["step"] == fixed else []
        listed.append(a_round(len(listed) + 1, "auto_fix", left,
                              CHANGES_APPLIED if answer.get("changed", True)
                              else NO_CHANGES_APPLIED))
    if gate and gate["step"] != fixed:
        listed = rounds.setdefault(gate["step"], [])
        if not listed:
            listed.append(a_round(1, "initial", [], None))
        listed[-1]["findings"] = [dict(f, line=1) for f in held]


def counted(state, text):
    """`text` with each step's row counting the findings its newest round
    holds, and an ended run's own count adding them up, as no-mistakes
    counts them."""
    for step, listed in state["rounds"].items():
        text = re.sub("(?m)^(    " + step + ",[a-z_]+),[0-9]+,",
                      lambda row, n=len(listed[-1]["findings"]): row.group(1) + ",%d," % n,
                      text)
    total = sum(len(listed[-1]["findings"]) for listed in state["rounds"].values())
    if total:
        text = re.sub("(?m)^  findings: 0$", "  findings: %d awaiting" % total, text)
    return text


def rounds_text(state):
    """The `axi rounds` answer: `(text, exit code)`."""
    scripted = state.get("rounds_answer")
    if scripted is not None:
        return scripted["stdout"], scripted["code"]
    step, seen = flag("--step"), state["seen"]
    if "--json" not in argv or not step or flag("--run") != seen["run"]:
        return "error: the double knows no such rounds: " + " ".join(argv) + "\\n", 1
    listed = state["rounds"].get(step)
    if listed is None:
        listed = ([a_round(1, "initial", [], None)]
                  if seen["steps"].get(step) == "completed" else [])
    return json.dumps({{"schema_version": 1, "run_id": seen["run"], "step": step,
                       "rounds": listed}}) + "\\n", 0


argv = sys.argv[1:]
branch = git("rev-parse", "--abbrev-ref", "HEAD")
head = git("rev-parse", "HEAD")
with open(LOG, "a", encoding="utf-8") as fh:
    fh.write(json.dumps({{"argv": argv, "cwd": os.getcwd(),
                         "stdin": stdin_text(),
                         "intent": intent_text(argv),
                         "head": head}}) + "\\n")
fill = {{"branch": branch, "head": head, "short": head[:8]}}
if argv[:2] == ["axi", "run"]:
    git("push", "-q", "--force", "no-mistakes", "HEAD:refs/heads/" + branch)
if argv == ["--version"]:
    print("no-mistakes version v" + VERSION + " (5732d1e) 2026-10-31T05:16:02Z")
    sys.exit(0)
state = load_state()
if state is not None:
    if argv[:2] == ["axi", "status"]:
        with locked():
            text = counted(state, status_now(load_state()))
        sys.stdout.write(text)
        sys.exit(0)
    if argv[:2] == ["axi", "rounds"]:
        text, code = rounds_text(state)
        sys.stdout.write(text)
        sys.exit(code)
    if argv[:2] in (["axi", "run"], ["axi", "respond"], ["axi", "answer"]):
        parked = state["seen"]["gate"] if state["active"] else None
        if argv[1] == "run" and parked and state["current"] is not None:
            sys.stdout.write(counted(state, state["current"]))
            sys.exit(0)
        if argv[1] != "run" and parked:
            refused = refusal(parked)
            if refused is not None:
                sys.stdout.write("error: " + refused + "\\n")
                sys.exit(1)
        index = state["index"]
        if index >= len(state["drive"]) or (argv[1] != "run" and not parked):
            sys.stdout.write(NO_ACTIVE_RUN)
            sys.exit(1)
        answer = state["drive"][index]
        if answer.get("ladders"):
            hold(answer["ladders"])
            state = load_state()
        state["index"] = index + 1
        state["clock"] = state.get("clock", 0) + answer.get("takes", 0)
        state["current"] = answer.get("status", answer["stdout"])
        state["active"] = answer["active"]
        note_rounds(state, answer, parked)
        state["seen"] = answer["seen"]
        if answer.get("preserves"):
            state["preserved"] = True
        save_state(state)
        sys.stdout.write(counted(state, answer["stdout"]))
        sys.exit(answer.get("code", 0))
    if argv[:2] == ["axi", "sync"] and "--recover" in argv:
        if state["active"]:
            sys.stdout.write(RECOVER_BLOCKED.format(**fill))
            sys.exit(1)
        if state["preserved"] and not state["recovered"]:
            git("fetch", "-q", state["gate"], state["branch"])
            git("merge", "-q", "--ff-only", "FETCH_HEAD")
            state["recovered"] = True
            save_state(state)
        after = git("rev-parse", "HEAD")
        sys.stdout.write(RECOVER.format(branch=branch, head=after, short=after[:8]))
        sys.exit(0)
if argv[:2] == ["axi", "status"]:
    sys.stdout.write(STATUS.format(**fill))
    sys.exit(0)
if argv[:2] == ["axi", "run"]:
    sys.stdout.write(RUN.format(**fill))
    sys.exit(0)
if argv[:2] == ["axi", "sync"] and "--recover" in argv:
    sys.stdout.write(RECOVER.format(**fill))
    sys.exit(0)
print("error: the double scripts no answer for " + " ".join(argv))
sys.exit(1)
'''


def is_version_query(call):
    """Whether a recorded call only asked the double its version."""
    return call["argv"] == ["--version"]


def is_run(call):
    return call["argv"][:2] == ["axi", "run"]


def is_respond(call):
    return call["argv"][:2] == ["axi", "respond"]


def is_answer(call):
    return call["argv"][:2] == ["axi", "answer"]


def is_recover(call):
    return call["argv"][:2] == ["axi", "sync"] and "--recover" in call["argv"]


def is_abort(call):
    """Whether a recorded call aborts the run: `axi abort`, `abort`, or a
    respond whose action is abort."""
    argv = call["argv"]
    return ("abort" in argv[:2]
            or "abort" in flag_values(argv, "--action"))


def listed_ids(argv, flag):
    """The finding ids `flag` names in `argv`, comma-separated or repeated,
    as a set."""
    return {part for value in flag_values(argv, flag)
            for part in value.split(",") if part}


def flag_values(argv, flag):
    """Every value `flag` is given in `argv`, written `--flag value` or
    `--flag=value`, in order."""
    values = []
    for i, arg in enumerate(argv):
        if arg == flag and i + 1 < len(argv):
            values.append(argv[i + 1])
        elif arg.startswith(flag + "="):
            values.append(arg.split("=", 1)[1])
    return values


def path_without_no_mistakes(extra=None):
    """The current PATH with every directory that holds a `no-mistakes`
    removed (so the real one can never run), `extra` put first when given."""
    kept = [d for d in os.environ.get("PATH", "").split(os.pathsep)
            if d and not os.path.exists(os.path.join(d, NO_MISTAKES))]
    return os.pathsep.join(([extra] if extra else []) + kept)


def board_answers(history_releases=None):
    """The scripted board's answers for a gate's release reads: the history
    (this release's row and the previous one's), the closed plans and the
    queue, each carrying the same titles; and the release's `release-gate`
    records, none filed yet."""
    if history_releases is None:
        history_releases = [
            {"labels": [RELEASE], "state": "in progress", "crCount": 2, "pendingCount": 0,
             "waves": [{"wave": "31", "crs": ["CR-GATE-1"], "pendingCount": 0},
                       {"wave": "32", "crs": ["CR-GATE-2"], "pendingCount": 0}]},
            {"labels": [PREVIOUS_TAG], "state": "shipped", "shippedAt": 1793000000,
             "tag": PREVIOUS_TAG, "crCount": 1, "pendingCount": 0,
             "waves": [{"wave": "30", "crs": [PREVIOUS_CR[0]], "pendingCount": 0}]},
        ]
    plans = [{"id": 900 + i, "cr": cr, "title": title, "merge": f"{i:040d}",
              "closedAt": 1797000000 + i, "status": "closed"}
             for i, (cr, title) in enumerate(
                 [*RELEASE_CRS.items(), PREVIOUS_CR], start=1)]
    entries = [{"cr": cr, "title": title, "release": RELEASE, "status": "done"}
               for cr, title in RELEASE_CRS.items()]
    entries.append({"cr": PREVIOUS_CR[0], "title": PREVIOUS_CR[1],
                    "release": PREVIOUS_TAG, "status": "done"})
    return {
        ("GET", HISTORY_PATH): (200, {"ok": True, "releases": history_releases}),
        ("GET", PLANS_PATH): (200, {"ok": True, "plans": plans}),
        ("GET", QUEUE_PATH): (200, {"ok": True, "entries": entries}),
        ("GET", PROJECT_MILESTONES_PATH): (200, {"ok": True, "milestones": [],
                                                "totalCount": 0}),
    }


# --- The scripted run's answers, in the shapes no-mistakes v1.106.1 gave. ---

#: The run the probes' sequence plays, and a second one a resumed gate starts.
RUN_ID = "01M9VFJD2WMJ42BJ6ESGF96ASB"
NEW_RUN_ID = "01M9VEXWRQ4WW87EPVKAHC7R70"

#: The fix commit the run preserves in the gate, as the drive probe's
#: review fix was.
FIX_FILE = "README.md"
FIX_SUBJECT = "no-mistakes(review): Update README to document hello(name)"

_STEP_ORDER = ("intent", "rebase", "review", "test", "document", "lint", "push", "pr", "ci")


def pipeline_steps(**statuses):
    """The nine steps in order, `(step, status)` each: a step not named is
    pending, and push, pr and ci are skipped."""
    return [(step, statuses.get(step, "skipped" if step in ("push", "pr", "ci") else "pending"))
            for step in _STEP_ORDER]


ALL_COMPLETED = pipeline_steps(intent="completed", rebase="completed", review="completed",
                               test="completed", document="completed", lint="completed")


def _quoted(text):
    return json.dumps(text)


def _run_block(run_id, branch, head, status, steps, findings):
    lines = ["run:",
             f"  id: {_quoted(run_id)}",
             f"  branch: {branch}",
             f"  status: {status}"]
    if status == "running":
        lines.append("  awaiting_agent: parked 0s")
    lines += [f"  head: {head[:8]}",
              f"  head_sha: {head}",
              "  verification_plan: none",
              f"  findings: {findings}",
              f"  steps[{len(steps)}]{{step,status,findings,duration_ms}}:"]
    lines += [f"    {step},{state},0,{0 if state in ('pending', 'skipped') else 1200}"
              for step, state in steps]
    return "\n".join(lines) + "\n"


def _branch_sync(branch, head, run_id, run_status, current_head, safety, note, code, command):
    return (
        "branch_sync:\n"
        "  state: pipeline_owned\n"
        "  changed: false\n"
        "  local:\n"
        f"    branch: {branch}\n"
        f"    head: {head}\n"
        "    clean: true\n"
        "  pipeline:\n"
        f"    run: {_quoted(run_id)}\n"
        f"    status: {run_status}\n"
        "    phase: pre_push\n"
        f"    submitted_head: {head}\n"
        f"    current_head: {current_head}\n"
        "    pushed_head: \"\"\n"
        "    pushed_at: 0\n"
        "    push_generation: 0\n"
        "  relation: equal\n"
        f"  safety: {safety}\n"
        "  pr_state: none\n"
        f"  note: {note}\n"
        "  next_action:\n"
        f"    code: {code}\n"
        f"    command: {command}\n")


_GATE_HELP = (
    "help[2]: Run `no-mistakes axi respond --action approve` to accept this step and continue,"
    "\"Run `no-mistakes axi respond --action fix --findings <ids> [--ignore <ids>]` to have the "
    "pipeline fix the selected findings (do not edit files yourself); list every finding below "
    "in `--findings` or `--ignore`, unless an earlier round of this step already decided it, "
    "and a finding that round chose to fix cannot be declined by a later response\"\n")


def parked_text(branch, head, gate_step, gate_status, findings, *, run_id=RUN_ID, steps=None,
                note=None):
    """An active run parked at a gate, as `axi run`, `axi respond` and `axi
    status` answer it. `findings` are `(id, severity, file, action,
    description)` rows; a file of "" is a finding on no file. `note` is the
    gate's own `note:` line, after its risk, as the gate payload probe
    recorded one."""
    if steps is None:
        done = _STEP_ORDER[:_STEP_ORDER.index(gate_step)]
        steps = pipeline_steps(**dict.fromkeys(done, "completed"), **{gate_step: gate_status})
    rows = [f"    {fid},{severity},{file if file else _quoted(file)},{action},{_quoted(text)}"
            for fid, severity, file, action, text in findings]
    return (_run_block(run_id, branch, head, "running", steps, f"{len(findings)} awaiting")
            + _branch_sync(branch, head, run_id, "running", head, "blocked_pipeline_owned",
                           "a validation run is active on this branch; do not make local "
                           "follow-up commits until it finishes",
                           "continue_active_run", "no-mistakes axi status")
            + "gate:\n"
            f"  step: {gate_step}\n"
            f"  status: {gate_status}\n"
            "  risk: medium\n"
            + (f"  note: {_quoted(note)}\n" if note is not None else "")
            + f"  findings[{len(findings)}]{{id,severity,file,action,description}}:\n"
            + "".join(row + "\n" for row in rows)
            + _GATE_HELP)


def ended_text(branch, head, outcome, *, run_id=RUN_ID, steps=None, preserved_head=None):
    """A run that has ended with `outcome`. With `preserved_head`, its fix
    commits are preserved in the gate, up to that head, and the answer says
    to recover custody."""
    text = _run_block(run_id, branch, preserved_head or head, "completed",
                      steps or ALL_COMPLETED, "0")
    if preserved_head is not None:
        text += _branch_sync(
            branch, head, run_id, "completed", preserved_head,
            "blocked_pipeline_owned_recoverable",
            "the run finished completed with unpublished pipeline commits preserved in the "
            "local gate; recover custody before any local follow-up commit",
            "recover_custody", "no-mistakes axi sync --recover")
    return text + f"outcome: {outcome}\n"


def answer(text, *, ended=False, preserves=False, changed=True, cut=()):
    """One scripted answer to an `axi run`, `axi respond` or `axi answer`.
    `changed` is whether the fix it ends, if it ends one, applied a change.
    `cut` are finding rows the step holds past the ones its gate lists: its
    newest round, and so its row in the run's steps, counts them too, as
    no-mistakes counts a findings list it cut."""
    return {"stdout": text, "active": not ended, "preserves": preserves, "code": 0,
            "changed": changed,
            "cut": [{"id": fid, "severity": severity, "file": file, "action": action,
                     "description": said}
                    for fid, severity, file, action, said in cut]}


def snapshot_seen(toon, text):
    """What a scripted no-mistakes text says of its run, for the double to
    answer the rest from: `run` its id, `steps` each step's status, and `gate`
    `{step, findings}` when it is parked at one, else None."""
    try:
        decoded = toon.decode(text)
    except Exception:  # an answer scripted unreadable says nothing of a run
        decoded = None
    decoded = decoded if isinstance(decoded, dict) else {}
    run, gate = decoded.get("run"), decoded.get("gate")
    run = run if isinstance(run, dict) else {}
    findings = ([dict(f, id=str(f.get("id"))) for f in gate.get("findings") or []
                 if isinstance(f, dict)] if isinstance(gate, dict) else [])
    return {"run": run.get("id"),
            "steps": {s.get("step"): s.get("status") for s in run.get("steps") or []
                      if isinstance(s, dict)},
            "gate": ({"step": gate.get("step"), "findings": findings}
                     if isinstance(gate, dict) else None)}


#: The longest a held `axi run` or `axi respond` waits for its ladders to be
#: read before it answers anyway.
LADDER_HOLD_CAP_SECONDS = 2.0


def holding(scripted, *ladders):
    """`scripted` (one answer to an `axi run` or `axi respond`), held while
    the run moves through `ladders`: until the call answers, each `axi
    status` answers the next of `ladders` in turn, the last one repeating.
    The call answers once every ladder has been read, or after
    `LADDER_HOLD_CAP_SECONDS` when nothing reads them."""
    return dict(scripted, ladders=list(ladders))


# --- A wait that runs out, in the shapes the wait probe measured on
# no-mistakes v1.106.1. ---

#: A run whose review step is still going: intent and rebase done, the rest
#: pending, push, pr and ci skipped.
REVIEW_RUNNING = pipeline_steps(intent="completed", rebase="completed", review="running")

#: How long each completed step took, as `axi status` lists it.
_STATUS_DURATIONS = {"intent": 3, "rebase": 41, "review": 11964, "test": 29451,
                     "document": 18493, "lint": 15}

#: The no-mistakes wait the gate asks for when its budget allows a whole one.
FULL_WAIT_SECONDS = 1800


def go_duration(seconds):
    """`seconds` written as no-mistakes writes a wait: 1800 as 30m0s, 200 as
    3m20s, 5 as 5s."""
    minutes, rest = divmod(int(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours}h{minutes}m{rest}s"
    if minutes:
        return f"{minutes}m{rest}s"
    return f"{rest}s"


def wait_flag(seconds):
    """The `--wait` value the gate passes for a wait of `seconds`."""
    return f"{seconds}s"


def status_stages(steps=REVIEW_RUNNING):
    """The stages a record lists for a run `running_status_text` answers with
    `steps`: each step reached, in order, with its duration."""
    names = {"completed": "passed", "failed": "failed", "skipped": "skipped"}
    return [{"stage": step, "status": names.get(state, "running"),
             "durationMs": _STATUS_DURATIONS[step] if state == "completed" else 0}
            for step, state in steps
            if step in _STATUS_DURATIONS and state != "pending"]


def elapsed_text(wait_seconds, steps=REVIEW_RUNNING, *, error=None):
    """An `axi run` or `axi respond` whose `--wait` ran out with the run
    still going: `run: running`, a line per step reached or skipped, the
    error and the help. `error` replaces the error line's text."""
    wait = go_duration(wait_seconds)
    lines = ["run: running"]
    lines += [f"  {step}: {state}" for step, state in steps if state != "pending"]
    lines.append(f"error: {error or f'wait of {wait} elapsed while driving the run'}")
    lines.append(
        "help[3]: This bounded hold ended; it is not a pipeline failure and does not "
        "mean the daemon is dead.,Run `no-mistakes axi status` to inspect progress,"
        f"Re-run `no-mistakes axi run` to reattach for another {wait}")
    return "\n".join(lines) + "\n"


def running_status_text(branch, head, *, run_id=RUN_ID, steps=REVIEW_RUNNING):
    """`axi status` of a run still going with no gate parked:
    `run.status: running`, its steps and its active step, and
    `branch_sync.next_action.code: continue_active_run`."""
    lines = ["run:",
             f"  id: {_quoted(run_id)}",
             f"  branch: {branch}",
             "  status: running",
             f"  head: {_quoted(head[:8])}",
             f"  head_sha: {_quoted(head)}",
             "  verification_plan: none",
             "  findings: none",
             f"  steps[{len(steps)}]{{step,status,findings,duration_ms}}:"]
    lines += [f"    {step},{state},0,"
              f"{_STATUS_DURATIONS.get(step, 0) if state == 'completed' else 0}"
              for step, state in steps]
    active = [step for step, state in steps if state == "running"]
    lines.append(f"  active_steps[{len(active)}]{{step,status,active_for,round_active_for,"
                 "last_activity,agent_pid,round}:")
    lines += [f"    {step},running,5s,5s,\"2s ago: pi producing output\",\"2921001\",starting"
              for step in active]
    return ("\n".join(lines) + "\n"
            + _branch_sync(branch, head, run_id, "running", head, "blocked_pipeline_owned",
                           "a validation run is active on this branch; do not make local "
                           "follow-up commits until it finishes",
                           "continue_active_run", "no-mistakes axi status"))


def failed_status_text(branch, head, *, run_id=RUN_ID):
    """`axi status` of a run that has ended failed at its review step."""
    steps = pipeline_steps(intent="completed", rebase="completed", review="failed")
    return _run_block(run_id, branch, head, "failed", steps, "0")


class ScriptedClock:
    """A `time` stand-in for the gate's release module: `monotonic()` is the
    real clock moved on by the seconds the double's scripted answers took
    (their `takes`), read from its state file at `state_path`."""

    def __init__(self, state_path):
        self.state_path = state_path

    def monotonic(self):
        try:
            with open(self.state_path, encoding="utf-8") as fh:
                taken = json.load(fh).get("clock", 0)
        except (OSError, ValueError):
            taken = 0
        return time.monotonic() + taken

    def __getattr__(self, name):
        return getattr(time, name)


def elapsed(text, status, *, active=True):
    """One scripted `axi run` or `axi respond` answer that exits 1, after
    which `axi status` answers `status`; `active` is whether the run still
    owns the branch."""
    return {"stdout": text, "active": active, "preserves": False, "code": 1,
            "status": status}


def declare_release_gate_wait(project_dir, value_ms):
    """Set the project's `release_gate_wait_ms` to `value_ms` in its
    `crucible.toml`, replacing a value declared before."""
    path = Path(project_dir, "crucible.toml")
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    text = re.sub(r"\n\[limits\.release_gate_wait_ms\]\nvalue = \d+\n", "", text)
    path.write_text(f"{text}\n[limits.release_gate_wait_ms]\nvalue = {value_ms}\n",
                    encoding="utf-8")


def stopping(step, finding):
    """The stopping record the gate keeps of a finding row."""
    fid, severity, file, _action, text = finding
    return {"id": fid, "step": step, "severity": severity, "file": file, "description": text}


class ReleaseGateCase(ReleaseStartCase):
    """A scratch git-flow project as the project directory: its origin and its
    `no-mistakes` remote are bare repositories beside it; `release/0.3.0` is
    checked out and pushed; the production branch carries `0.2.0` at its tip.
    The double is on `PATH` and the real `no-mistakes` is not. Every client is
    driven in process through its real `main()`.

    Class attributes shape the project before it is built:"""

    #: The production branch's name; set `gitflow.branch.master` when not `master`.
    production = "master"
    #: `gitflow.prefix.release`, or None to leave it unset (`release/`).
    release_prefix = None
    #: The tags on the production branch: `OLDER_TAG` on its first commit and
    #: `PREVIOUS_TAG` on its tip. False builds a project with no tag at all.
    tagged = True
    #: Push one more commit to origin's production branch after its tag.
    advance_origin_base = False
    #: Add the `no-mistakes` remote, as `no-mistakes init` does.
    nm_remote = True
    #: The branch checked out when the gate is driven; None is the release branch.
    checkout = None
    #: The version the double answers.
    double_version = NEEDED_VERSION
    #: Put the double on PATH.
    double_on_path = True
    #: A `[gate] skip` list to declare in the project's crucible.toml, or None.
    gate_skip: tuple[str, ...] | None = None
    #: Values set on each driven client's settings instance for the drive
    #: (`module._axi().SETTINGS`), each restored in the test's cleanup.
    client_settings: dict[str, float] = {}

    def prepare_project(self):
        scratch = os.path.realpath(tempfile.mkdtemp(prefix="release-gate-remotes-"))
        self.addCleanup(shutil.rmtree, scratch, True)
        self.scratch = scratch
        empty_config = os.path.join(scratch, "empty.gitconfig")
        Path(empty_config).write_text("", encoding="utf-8")
        env = mock.patch.dict(os.environ, {
            "GIT_CONFIG_GLOBAL": empty_config,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "release-gate-fixture",
            "GIT_AUTHOR_EMAIL": "release-gate-fixture@example.invalid",
            "GIT_COMMITTER_NAME": "release-gate-fixture",
            "GIT_COMMITTER_EMAIL": "release-gate-fixture@example.invalid",
        })
        env.start()
        self.addCleanup(env.stop)
        for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
            os.environ.pop(name, None)

        self.origin = os.path.join(scratch, "origin.git")
        self.gate_remote = os.path.join(scratch, "gate.git")
        self.run_git(scratch, "init", "-q", "--bare", "-b", self.production, self.origin)
        self.run_git(scratch, "init", "-q", "--bare", "-b", self.production, self.gate_remote)

        self.git("init", "-q", "-b", self.production)
        exclude = Path(self.tmpdir, ".git", "info", "exclude")
        exclude.parent.mkdir(parents=True, exist_ok=True)
        exclude.write_text(".env\ncrucible.toml\n", encoding="utf-8")
        self.git("remote", "add", "origin", self.origin)
        if self.production != "master":
            self.git("config", "gitflow.branch.master", self.production)
        if self.release_prefix is not None:
            self.git("config", "gitflow.prefix.release", self.release_prefix)

        self.commit("greet.py", "def greet(name):\n    return f'Hello, {name}!'\n", "initial")
        if self.tagged:
            self.git("tag", OLDER_TAG)
        self.commit("CHANGELOG.md", CHANGELOG.replace(f"## [{RELEASE}]", "## [old]"),
                    "the previous release")
        if self.tagged:
            self.git("tag", PREVIOUS_TAG)
        self.git("push", "-q", "origin", self.production, "--tags")
        self.git("checkout", "-q", "-b", "develop")
        self.git("push", "-q", "origin", "develop")

        if self.advance_origin_base:
            self.git("checkout", "-q", self.production)
            self.commit("HOTFIX.md", "a commit after the tag\n", "a commit past the tag")
            self.git("push", "-q", "origin", self.production)
            self.git("reset", "-q", "--hard", PREVIOUS_TAG if self.tagged else "HEAD~1")
            self.git("checkout", "-q", "develop")

        self.release_branch = (self.release_prefix or "release/") + RELEASE
        self.git("checkout", "-q", "-b", self.release_branch)
        self.commit("greet.py", "def hello(name):\n    return f'Hello, {name}!'\n",
                    "rename greet to hello")
        self.commit("CHANGELOG.md", CHANGELOG, "the release's changelog section")
        self.git("push", "-q", "origin", self.release_branch)
        self.release_head = self.git("rev-parse", "HEAD")
        if self.nm_remote:
            self.git("remote", "add", NO_MISTAKES, self.gate_remote)
        self.git("fetch", "-q", "origin")
        if self.checkout is not None:
            self.git("checkout", "-q", self.checkout)

        self.log_path = os.path.join(scratch, "no-mistakes-calls.jsonl")
        self.state_path = os.path.join(scratch, "no-mistakes-state.json")
        bin_dir = os.path.join(scratch, "bin")
        os.mkdir(bin_dir)
        double = Path(bin_dir, NO_MISTAKES)
        double.write_text(_DOUBLE.format(
            python=sys.executable, log=self.log_path, state=self.state_path,
            version=self.double_version, status=_STATUS_NO_RUNS, run=_RUN_PASSED,
            recover=_RECOVER_RETURNED, recover_blocked=_RECOVER_BLOCKED_ACTIVE,
            no_active_run=_NO_ACTIVE_RUN, hold_cap=LADDER_HOLD_CAP_SECONDS,
            question_open=QUESTION_OPEN_ERROR, findings_left_out=FINDINGS_LEFT_OUT_ERROR,
            no_such_question=NO_SUCH_QUESTION_ERROR, changes_applied=CHANGES_APPLIED,
            no_changes_applied=NO_CHANGES_APPLIED),
            encoding="utf-8")
        double.chmod(double.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        path = path_without_no_mistakes(bin_dir if self.double_on_path else None)
        path_patch = mock.patch.dict(os.environ, {"PATH": path})
        path_patch.start()
        self.addCleanup(path_patch.stop)

    def setUp(self):
        super().setUp()
        if self.gate_skip is not None:
            listed = ", ".join(json.dumps(step) for step in self.gate_skip)
            with open(os.path.join(self.tmpdir, "crucible.toml"), "a", encoding="utf-8") as fh:
                fh.write(f"\n[gate]\nskip = [{listed}]\n")

    @staticmethod
    def run_git(cwd, *args):
        """Run git; a fixture that cannot build its repository is a fixture
        bug, so a failure raises."""
        return subprocess.run(
            ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
             "-c", "tag.gpgsign=false", *args],
            cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()

    def git(self, *args):
        return self.run_git(self.tmpdir, *args)

    def commit(self, name, text, message):
        Path(self.tmpdir, name).write_text(text, encoding="utf-8")
        self.git("add", name)
        self.git("commit", "-q", "-m", message)

    def origin_refs(self):
        return self.run_git(self.scratch, "ls-remote", self.origin)

    def calls(self):
        """Every call the double recorded, in order."""
        if not os.path.exists(self.log_path):
            return []
        with open(self.log_path, encoding="utf-8") as fh:
            return [json.loads(line) for line in fh if line.strip()]

    def pipeline_calls(self):
        """The recorded calls other than `--version`."""
        return [c for c in self.calls() if not is_version_query(c)]

    def run_calls(self):
        return [c for c in self.calls() if c["argv"][:2] == ["axi", "run"]]

    def drive_raw(self, client, board, *argv):
        """Drive `client`'s `release-gate` with `argv`: its exit code, stdout
        and stderr as they came."""
        if os.path.exists(self.log_path):
            os.remove(self.log_path)
        module = _load_module_by_path(
            self.clients[client], f"release_gate_under_test_{client.replace('-', '_')}")
        for name, value in self.client_settings.items():
            instance = module._axi().SETTINGS
            self.addCleanup(setattr, instance, name, getattr(instance, name))
            setattr(instance, name, value)
        with mock.patch("urllib.request.urlopen", board), \
                self.verification_stand_in(module):
            return _run_main(module, [
                VERB, "--release", RELEASE, *argv,
                "--agent", AGENT, "--project-dir", self.tmpdir])

    def drive(self, client, board, *argv):
        code, out, err = self.drive_raw(client, board, *argv)
        decoded = self.toon.decode(out) if out.strip() else {}
        self.assertIn("axi", decoded,
                      f"[{client}] stdout must be a TOON-AXI envelope; "
                      f"stdout={out!r} stderr={err!r}")
        return code, decoded["axi"], err

    #: Drive the gate's real verification (`pre-merge-gate` through the
    #: client). False stands a passing full gate in for it: a test whose
    #: subject is no-mistakes' stages never runs a suite.
    verifies_for_real = False

    def verification_stand_in(self, module) -> contextlib.AbstractContextManager:
        """For one drive, the loaded client's release module answers its
        verification's `run_client_verb` with a passing full gate, unless
        `verifies_for_real`."""
        if self.verifies_for_real:
            return contextlib.nullcontext()
        release = module._axi().cmd_release_gate.__globals__
        passing = {"ok": True, "scope": "full", "suites": []}
        return mock.patch.dict(release, {"run_client_verb": lambda *_a, **_k: (0, passing)})

    @staticmethod
    def said(axi):
        """The envelope's error and help as one text, to look a name up in."""
        return " ".join([str(axi.get("error") or "")]
                        + [str(line) for line in axi.get("help") or []])


class ScriptedGateCase(ReleaseGateCase):
    """A `ReleaseGateCase` whose double plays a scripted run. The gate's own
    clone of the project (beside it, never pushed anywhere) holds the fix
    commit a run preserves, one commit past the release head on the release
    branch; the double's recover fast-forwards the project onto it."""

    def setUp(self):
        super().setUp()
        self.gate_clone = os.path.join(self.scratch, "gate-clone")
        self.run_git(self.scratch, "clone", "-q", "-b", self.release_branch,
                     self.tmpdir, self.gate_clone)
        Path(self.gate_clone, FIX_FILE).write_text(
            "# probe\n\nCall `hello(name)` to get a greeting.\n", encoding="utf-8")
        self.run_git(self.gate_clone, "add", FIX_FILE)
        self.run_git(self.gate_clone, "commit", "-q", "-m", FIX_SUBJECT)
        self.fix_sha = self.run_git(self.gate_clone, "rev-parse", "HEAD")

    def parked(self, gate_step, gate_status, findings, **kwargs):
        return parked_text(self.release_branch, self.release_head, gate_step, gate_status,
                           findings, **kwargs)

    def ended(self, outcome, *, preserved=False, **kwargs):
        return ended_text(self.release_branch, self.release_head, outcome,
                          preserved_head=self.fix_sha if preserved else None, **kwargs)

    def script_run(self, drive, *, status=None, active=False, preserved=False, parked=None):
        """Script the double with the `drive` answers, from a starting
        `status`: whether a run is active, and whether a fix is already
        preserved. `parked` starts it at a run parked with that text instead:
        the gate stays open until an answer it takes, which plays the first
        of `drive`."""
        start = parked if parked is not None else status
        if start is None:
            start = _STATUS_NO_RUNS.format(branch=self.release_branch)
        seen = snapshot_seen(self.toon, start)
        gate = seen["gate"]
        state = {
            "status": start,
            "current": parked,
            "drive": [dict(entry, seen=snapshot_seen(
                self.toon, entry.get("status", entry["stdout"]))) for entry in drive],
            "index": 0,
            "active": active or parked is not None,
            "preserved": preserved,
            "recovered": False,
            "gate": self.gate_clone,
            "branch": self.release_branch,
            "seen": seen,
            "rounds": {} if gate is None else {gate["step"]: [{
                "round": 1, "trigger": "initial", "selected_finding_ids": None,
                "fix_summary": None,
                "findings": [dict(f, line=1) for f in gate["findings"]]}]},
        }
        with open(self.state_path, "w", encoding="utf-8") as fh:
            json.dump(state, fh)

    def answer_rounds_with(self, stdout, code):
        """Make every `axi rounds` of the scripted run answer `stdout` and
        exit `code`."""
        with open(self.state_path, encoding="utf-8") as fh:
            state = json.load(fh)
        state["rounds_answer"] = {"stdout": stdout, "code": code}
        with open(self.state_path, "w", encoding="utf-8") as fh:
            json.dump(state, fh)

    def reset_project(self):
        """Put the project back on the release head, the double scripted
        with nothing."""
        self.git("checkout", "-q", "-f", self.release_branch)
        self.git("reset", "-q", "--hard", self.release_head)
        if os.path.exists(self.state_path):
            os.remove(self.state_path)

    def drive_scripted(self, client, drive, *, status=None, active=False, preserved=False):
        """Put the project back on the release head, script the double
        (`script_run`), and drive `client`."""
        self.reset_project()
        self.script_run(drive, status=status, active=active, preserved=preserved)
        return self.drive(client, ScriptedBoard(board_answers()))

    def running_status(self, **kwargs):
        return running_status_text(self.release_branch, self.release_head, **kwargs)

    def elapsed(self, wait_seconds, status=None, **kwargs):
        """A wait of `wait_seconds` that ran out; `axi status` then answers
        `status`, by default the run still going at its review step."""
        return elapsed(elapsed_text(wait_seconds, **kwargs),
                       status if status is not None else self.running_status())

    def drive_calls(self):
        return [c for c in self.calls() if is_run(c) or is_respond(c) or is_answer(c)]

    def waits(self):
        """The `--wait` values of every `axi run`, `axi respond` and `axi
        answer`, in order."""
        return [flag_values(c["argv"], "--wait") for c in self.drive_calls()]

    def respond_calls(self):
        return [c for c in self.calls() if is_respond(c)]

    def answer_calls(self):
        return [c for c in self.calls() if is_answer(c)]

    def assert_never_aborted(self, client):
        aborts = [c["argv"] for c in self.calls() if is_abort(c)]
        self.assertEqual(aborts, [], f"[{client}] the gate never aborts; calls={self.calls()!r}")

    def envelope_list(self, client, axi, field):
        """The envelope's `field`, which must be there and a list (an empty
        one is emitted as `[]`)."""
        self.assertIn(field, axi, f"[{client}] the envelope holds `{field}`; {axi!r}")
        self.assertIsInstance(axi[field], list, f"[{client}] {axi!r}")
        return axi[field]

    def assert_stopped(self, client, axi, expected):
        """`stopped` holds exactly the `expected` records, once each, in any
        order; a finding on no file may say its file as null or empty."""
        fields = ("id", "step", "severity", "file", "description")
        stopped = self.envelope_list(client, axi, "stopped")
        got = [{k: (entry.get(k) if k != "file" else entry.get(k) or "") for k in fields}
               for entry in stopped if isinstance(entry, dict)]
        self.assertEqual(len(got), len(stopped), f"[{client}] {axi!r}")
        by_id = operator.itemgetter("id")
        self.assertEqual(sorted(got, key=by_id), sorted(expected, key=by_id),
                         f"[{client}] stopped={axi.get('stopped')!r}")


# --- The release checks and the release's verification, after no-mistakes. ---
#
# A gate whose no-mistakes run passed goes on to two stages of its own, each
# listed in the envelope's `steps` after no-mistakes' steps, once it runs, as
# `{step, status, detail}`:
#
# - `release-checks`: `CHANGELOG.md` at HEAD holds a dated `## [X.Y.Z] -
#   YYYY-MM-DD` section with notes under it, then the project's declared
#   `[release] check` command runs in the project directory with `{release}`
#   replaced by the label;
# - `verification`: one full `pre-merge-gate --release X.Y.Z` through the
#   client, filing every suite it runs under the release.

#: The two stages' names in the envelope's `steps`, and their two statuses.
RELEASE_CHECKS = "release-checks"
VERIFICATION = "verification"
STAGE_PASSED = "passed"
STAGE_FAILED = "failed"

#: The clients whose `pre-merge-gate` the fixture below can run in full: the
#: python client runs its declared unittest suites with the interpreter that
#: runs this suite. Every other client needs a toolchain the fixture does not
#: provide, so it is covered for `release-checks` alone.
VERIFYING_CLIENTS = ("python",)

#: A declared python suite that passes, and one that fails.
PASSING_SUITE = "unit/harbour"
RED_SUITE = "unit/lighthouse"

#: The release's own CHANGELOG section, in each shape the release checks
#: refuse, as `CHANGELOG.md` would hold it at HEAD.
CHANGELOG_WITHOUT_RELEASE = CHANGELOG.replace(
    f"## [{RELEASE}] - 2026-12-20\n\n{CHANGELOG_RELEASE_BODY}\n", "")
CHANGELOG_UNDATED = CHANGELOG.replace(f"## [{RELEASE}] - 2026-12-20", f"## [{RELEASE}]")
CHANGELOG_EMPTY_SECTION = CHANGELOG.replace(CHANGELOG_RELEASE_BODY, "")

#: The words a failing declared check prints, one on each stream.
CHECK_STDOUT_WORD = "periwinkle"
CHECK_STDERR_WORD = "tamarind"

#: The path the declared check reads on the board, so the board's wire order
#: places the check against the verification's runs.
CHECK_PROBE_PATH = "/probe/release-check"

#: The real transport, taken before any test patches it.
_REAL_URLOPEN = urllib.request.urlopen

RUN_START_PATH = "/api/v2/runs/start"
MILESTONES_PATH = "/api/v2/milestones"

_CHECK_SCRIPT = '''#!{python}
"""The project's declared release check, for the release-gate suites."""
import json, os, sys, urllib.request

with open({log!r}, "a", encoding="utf-8") as fh:
    fh.write(json.dumps({{"cwd": os.getcwd(), "argv": sys.argv[1:]}}) + "\\n")
try:
    urllib.request.urlopen({probe!r}, timeout=5).read()
except OSError:
    pass
if {fail!r}:
    print("the version check failed: " + {out_word!r})
    print("the release is behind: " + {err_word!r}, file=sys.stderr)
    sys.exit(3)
'''

_SUITE_TEST = '''import unittest


class ProbeCase(unittest.TestCase):
    def test_the_probe_{name}(self):
        self.assertEqual(1, {value})
'''


def release_stages(axi):
    """The entries the envelope's `steps` lists after no-mistakes' nine, as
    `(step, status, detail)`; None when the first nine are not no-mistakes'
    own steps in order."""
    steps = [s for s in axi.get("steps") or [] if isinstance(s, dict)]
    if [s.get("step") for s in steps[:len(_STEP_ORDER)]] != list(_STEP_ORDER):
        return None
    return [(s.get("step"), s.get("status"), s.get("detail"))
            for s in steps[len(_STEP_ORDER):]]


def first_release_stage(axi):
    """The first entry listed after no-mistakes' steps, as `(step,
    status)`, or None when nothing is: the stage a gate whose no-mistakes
    run passed goes on to."""
    stages = release_stages(axi) or []
    return stages[0][:2] if stages else None


class ReleaseStagesCase(ScriptedGateCase):
    """A `ScriptedGateCase` whose project declares a real loopback board, its
    python suites and its release check, so the gate's release checks and
    its verification run against it.

    The board is a `RecordingBoard` declared in the project's own
    `crucible.toml`; it answers the gate's release reads as `board_answers`
    does. `drive` patches no transport: the client reaches the board over
    loopback, in process or from any process it starts.

    Class attributes shape the project:"""

    #: The declared check: "pass" exits 0, "fail" prints `CHECK_STDOUT_WORD`
    #: and `CHECK_STDERR_WORD` and exits 3, None declares no `[release] check`.
    release_check = "pass"
    #: The declared python suites, `(key, passes)` each, each with one test.
    suites: tuple[tuple[str, bool], ...] = ((PASSING_SUITE, True),)
    #: These drives reach the real verification.
    verifies_for_real = True

    def setUp(self):
        super().setUp()
        scrubbed = mock.patch.dict(os.environ)
        scrubbed.start()
        self.addCleanup(scrubbed.stop)
        for key in ENV_KEYS_TO_SCRUB:
            os.environ.pop(key, None)
        self.board = RecordingBoard()
        self.addCleanup(self.board.close)
        for (method, path), (status, payload) in board_answers().items():
            self.board.answer(method, path, payload, status=status, prefix=True)
        declare_and_require_board(self.tmpdir, self.board.url, "a release-gate drive")
        with open(os.path.join(self.tmpdir, ".git", "info", "exclude"), "a",
                  encoding="utf-8") as fh:
            fh.write("tests/\ntest-reports/\n")
        declared = []
        for key, passes in self.suites:
            tier, label = key.split("/")
            start = f"tests/{label}/{tier}"
            Path(self.tmpdir, start).mkdir(parents=True)
            Path(self.tmpdir, start, f"test_{label}.py").write_text(
                _SUITE_TEST.format(name=label, value=1 if passes else 2), encoding="utf-8")
            declared.append(f'[targets."{key}"]\nframework = "unittest"\n'
                            f'start_dir = "{start}"\n')
        self.check_log = os.path.join(self.scratch, "release-check-calls.jsonl")
        if self.release_check is not None:
            script = os.path.join(self.scratch, "release_check.py")
            Path(script).write_text(_CHECK_SCRIPT.format(
                python=sys.executable, log=self.check_log,
                probe=self.board.url + CHECK_PROBE_PATH,
                fail=self.release_check == "fail",
                out_word=CHECK_STDOUT_WORD, err_word=CHECK_STDERR_WORD),
                encoding="utf-8")
            command = f"{shlex.quote(sys.executable)} {shlex.quote(script)} {{release}}"
            declared.append(f"[release]\ncheck = {json.dumps(command)}\n")
        with open(os.path.join(self.tmpdir, "crucible.toml"), "a", encoding="utf-8") as fh:
            fh.write("\n" + "\n".join(declared))
        self.tree_changelog = None
        self.events_before = 0

    def commit_release_changelog(self, text):
        """Commit `text` as `CHANGELOG.md` on the release branch, push it to
        origin, and make it the head every drive starts from."""
        self.git("checkout", "-q", "-f", self.release_branch)
        self.git("reset", "-q", "--hard", self.release_head)
        self.commit("CHANGELOG.md", text, "the release's changelog, reshaped")
        self.git("push", "-q", "-f", "origin", self.release_branch)
        self.release_head = self.git("rev-parse", "HEAD")

    def drive(self, client, board, *argv):
        """Drive `client` against the declared board; `board`, the scripted
        fake a `ScriptedGateCase` drive passes, is not used. When
        `tree_changelog` is set, `CHANGELOG.md` in the working tree is
        rewritten to it first, uncommitted."""
        if os.path.exists(self.check_log):
            os.remove(self.check_log)
        if self.tree_changelog is not None:
            Path(self.tmpdir, "CHANGELOG.md").write_text(self.tree_changelog, encoding="utf-8")
        self.events_before = len(self.board.events)
        return super().drive(client, _REAL_URLOPEN, *argv)

    def passing_run(self):
        """A no-mistakes run that ends `passed`, with nothing stopped."""
        return [answer(self.ended("passed"), ended=True)]

    def events(self):
        """`(method, path, body)` for every request the board took during
        the last drive, in wire order."""
        return [(m, p, b) for _, m, p, b in list(self.board.events)[self.events_before:]]

    def run_starts(self):
        return [b or {} for m, p, b in self.events() if m == "POST" and p == RUN_START_PATH]

    def ingests(self):
        return [b or {} for m, p, b in self.events() if m == "POST" and p in INGEST_PATHS]

    def gate_milestones(self):
        return [b for m, p, b in self.events()
                if m == "POST" and p == MILESTONES_PATH and isinstance(b, dict)
                and b.get("type") == "pre-merge-gate"]

    def check_calls(self):
        """Every run of the declared check during the last drive: its
        working directory and its arguments."""
        if not os.path.exists(self.check_log):
            return []
        with open(self.check_log, encoding="utf-8") as fh:
            return [json.loads(line) for line in fh if line.strip()]

    def stages(self, client, axi):
        """`release_stages(axi)`, which must find no-mistakes' steps first."""
        stages = release_stages(axi)
        if stages is None:
            self.fail(f"[{client}] no-mistakes' steps must come first; "
                      f"steps={axi.get('steps')!r}")
        return stages


def check_script_command(case, tail=""):
    """The command line declaring `case`'s check script (written when its
    `release_check` is not None), `{release}` as its one argument, and then
    `tail` verbatim."""
    script = os.path.join(case.scratch, "release_check.py")
    command = f"{shlex.quote(sys.executable)} {shlex.quote(script)} {{release}}"
    return f"{command} {tail}" if tail else command


def redeclare_release_check(project_dir, value):
    """Replace the `[release]` table of the project's `crucible.toml` with
    one whose `check` is `value`, a TOML value written as given."""
    path = Path(project_dir, "crucible.toml")
    text = path.read_text(encoding="utf-8").split("\n[release]\n")[0].rstrip("\n")
    path.write_text(f"{text}\n\n[release]\ncheck = {value}\n", encoding="utf-8")


def install_declaring(scratch, config_text):
    """A client install of its own under `scratch`: a `clients` link to the
    checkout's client source and a `crucible.toml` holding `config_text`.
    Answers its clients by name, as `ReleaseGateCase.clients` holds them."""
    install = Path(scratch, "own-install")
    install.mkdir()
    os.symlink(CLIENT_SOURCE_DIR, install / "clients", target_is_directory=True)
    (install / "crucible.toml").write_text(config_text, encoding="utf-8")
    return {p.name[: -len("-crucible.py")]: p
            for p in sorted((install / "clients").glob("*-crucible.py"))}
