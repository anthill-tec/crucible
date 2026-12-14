"""The captured `no-mistakes axi status` snapshots a gate's seal is decided
from: shared by the in-process sealing tests
(`tests/client/unit/test_a_run_with_no_verdict_is_never_sealed_green.py`) and
the `gate-run` drives
(`tests/client/bun/integration/test_a_run_still_going_is_never_sealed.py`)."""


# The bounded hold's own words, from the return documented for `axi run`'s
# `--wait` (default 8m).
HOLD_ERROR = "wait of 8m0s elapsed while driving the run"


RESOLVED_WITH_SKIPS = "passed-with-skips"


# `no-mistakes axi status` on this repository's own release run, 2026-09-10:
# nine rows, two of them genuinely `skipped`, and an outcome string in no
# vocabulary the fleet has.
_RESOLVED_SNAPSHOT = (
    'run:\n'
    '  id: "01M2270SJ5PQW4KBBBV3XCPMM5"\n'
    '  branch: release/0.2.0\n'
    '  status: completed\n'
    '  head: a5ad0134\n'
    '  head_sha: a5ad01346d028653be14854f1573562d8769d4b0\n'
    '  findings: 1 info\n'
    '  steps[9]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,2\n'
    '    rebase,completed,0,1410\n'
    '    review,completed,1,1222511\n'
    '    test,completed,0,977426\n'
    '    document,completed,0,879816\n'
    '    lint,completed,0,6\n'
    '    push,completed,0,4374\n'
    '    pr,skipped,0,752\n'
    '    ci,skipped,0,715\n'
    'outcome: ' + RESOLVED_WITH_SKIPS + '\n'
)


# The BOUNDED HOLD: the captured ladder above, carrying the documented
# `--wait`-elapsed return instead of a terminus. Its facts are the ones the
# 2026-09-09 run really had — no `outcome` key at all, `review` still
# `awaiting_approval` with four findings, the unrun steps `pending`, and the
# tool's own `error` line. Nothing else about the shape is changed.
_HOLD_SNAPSHOT = (
    'run:\n'
    '  id: "01M2270SJ5PQW4KBBBV3XCPMM5"\n'
    '  branch: release/0.2.0\n'
    '  status: running\n'
    '  head: a5ad0134\n'
    '  head_sha: a5ad01346d028653be14854f1573562d8769d4b0\n'
    '  findings: 4\n'
    '  steps[9]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,2\n'
    '    rebase,completed,0,1410\n'
    '    review,awaiting_approval,4,1222511\n'
    '    test,pending,0,0\n'
    '    document,pending,0,0\n'
    '    lint,pending,0,0\n'
    '    push,pending,0,0\n'
    '    pr,pending,0,0\n'
    '    ci,pending,0,0\n'
    'error: ' + HOLD_ERROR + '\n'
)


def _resolved_as(outcome):
    """The captured resolved snapshot with its outcome line replaced — the ONE
    fact under test in each sealing case, changed on the real shape rather than
    written from scratch beside it."""
    return _RESOLVED_SNAPSHOT.replace(
        "outcome: " + RESOLVED_WITH_SKIPS, "outcome: " + outcome)


def _snapshot_with_unrun_steps_at(state):
    """The captured HOLD shape with every not-yet-finished row at `state`. The
    completed rows stay completed: a real held run has history behind it, and a
    ladder of nothing but one status would not be the shape the fallback reads.
    """
    return (_HOLD_SNAPSHOT
            .replace(",awaiting_approval,", "," + state + ",")
            .replace(",pending,", "," + state + ","))


# A run that FAILED is not a run that is still going: the failure is itself a
# resolved fact, so it seals even though the tool's snapshot carries no
# top-level outcome. The wait-elapsed line is dropped with it — a failed run is
# not a held one.
_FAILED_STEP_SNAPSHOT = (_HOLD_SNAPSHOT
                         .replace(",awaiting_approval,", ",failed,")
                         .replace("error: " + HOLD_ERROR + "\n", ""))
