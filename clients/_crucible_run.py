"""The run and ingest pipeline the client fleet shares.

Every suite-running verb of every stack client opens a run on the board, runs
its runner with the output streamed and narrated, files the runner's reports
through one ingest, and settles the run however it ends (filed, aborted, or
left to the server's sweep after a signal). That pipeline lives here, beside
`_crucible_axi.py`, the core every client loads.

No client loads this module. The core loads it by file path from its own
directory, eagerly, under a name derived from its own (`f"{__name__}_run"`),
so each client's core instance gets a run module of its own, and re-exports
every name it defines: `_axi().ingest_reports` and a test's
`axi.ingest_reports` keep working. Once loaded, the core binds `_core` to a
live view of its own namespace, and every core name this module uses
(`post_ingest`, `emit_axi`, the gated-run bookkeeping, ...) is read through
that view at call time, so a test that patches a core name reaches the code
here. A call between two functions of this module resolves here.

It imports only the standard library.
"""

import contextlib
import fnmatch
import glob
import json
import os
import re
import resource
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import xml.etree.ElementTree as ET
from collections.abc import Callable
from typing import Any

#: The core this module is bound to: a live view of `_crucible_axi.py`'s
#: namespace, set by the core's loader once this module has run. Every core
#: name is read through it at call time, never copied. It is typed `Any` so a
#: type checker resolves the core's names through it.
_core: Any = None


class ClientSettings:
    """The intervals the fleet's clients run on, held on ONE mutable instance,
    `SETTINGS`, which the core re-exports as the same object.

    Each reader reads its attribute at the point of use: the relay and the
    stream tick when they wake, the narrator when it is built, the gate-run
    ladder on each iteration and each client's `_get` when it is called. So an
    attribute set on the instance reaches code built before it was set. A
    caller sets attributes on it and never rebinds the name.

    Nothing a user sets reaches it: no environment variable, configuration key
    or flag. Its values are the production intervals.
    """

    def __init__(self) -> None:
        #: How often the relay's and the stream tick's threads wake (the
        #: board's LIVE_FRAME_MS and the narrator's cadence).
        self.relay_seconds: float = 2.0
        #: The narrator's throttle between two posted updates.
        self.narrator_seconds: float = 2.0
        #: How often `gate-run` asks for an interim snapshot of its run.
        self.gate_poll_cadence_seconds: float = 2.0
        #: How long `gate-run` sleeps between two checks of its run.
        self.gate_poll_tick_seconds: float = 0.4
        #: The bound on each client's board read (`_get`).
        self.read_timeout_seconds: float = 10


#: The one settings instance every client reads its intervals from.
SETTINGS = ClientSettings()


# ── CR-CRU-111 §S4 — a `unit` run that WAITS says so (AC6b) ───────────────
#
# `unit` is the one tier of the six whose MEANING forbids waiting ("no wait on
# the clock", the core's `TIER_MEANINGS`), so a run of it that spends its wall clock
# not computing has taken a dependency its tier does not name. The check is
# scoped to that tier alone and it is deliberate: `integration`, `e2e`,
# `regression` and `bdd` name real elapsed time as a dependency by definition,
# and a warning there would be noise, not a finding.
#
# It WARNS and never refuses. Classification is the project's decision, so the
# client reports the contradiction rather than vetoing it: `ok` and the exit
# code are the run's own, untouched, and a check that turned a passing suite
# red would be a worse defect than the one it detects.
#
# The measurement is `resource.getrusage(RUSAGE_CHILDREN)` deltas taken around
# the client's OWN `subprocess.run` — stdlib, no dependency. Measured
# discrimination: a sleeping child reads 38.4x, a CPU-bound child 1.00x, and
# this repo's own unit target 1.09x (17.8 s wall / 16.3 s CPU), so 2x sits ~1.8x
# above a real unit suite and ~19x below a sleeping one. `RUSAGE_CHILDREN` sums
# CPU across cores, so a PARALLEL runner reads BELOW 1x and can never
# false-positive — the asymmetry is the reason this factor is safe.
#
# BOUND, stated where the mechanism is: `RUSAGE_CHILDREN` is a per-PROCESS
# cumulative counter, so a delta taken around one `subprocess.run` is
# attributable to that child only while the bracketed call spawns exactly ONE.
# Every `unit` run in the fleet does. Widening this check past `unit` would
# demand a delta per `subprocess.run` rather than one per verb (a gate that
# brings a compose stack up spawns two), which is why widening it is not a
# wording change.
UNIT_RUN_WALL_EXCEEDS_CPU_CODE = "unit-run-wall-exceeds-cpu"

# The tier the check is scoped to, and the factor §S4 states: wall at or over
# 2x CPU. Named rather than spelled at the comparison so the one definition the
# fleet shares is also the one it prints.
WALL_VS_CPU_TIER = "unit"
WALL_VS_CPU_FACTOR = 2.0


class ChildRunTiming:
    """§S4 — the bracket around a child run: wall seconds, child CPU seconds,
    and the ratio between them.

    Used as a context manager around the ONE `subprocess.run` a test verb makes
    (`with ChildRunTiming() as timing: result = _run_logged(...)`), so the
    rusage delta covers that child and nothing else. `wall` and `cpu` are 0.0
    until the block exits, and never negative: a monotonic clock cannot go
    backwards, and a rusage counter is cumulative, but clamping costs nothing
    and keeps a nonsense figure out of a warning.

    `ratio` is None when no CPU was measurable at all rather than raising or
    reporting an infinity — a child that consumed no measurable CPU is the
    STRONGEST form of the condition this exists to detect, so the division is
    guarded and the caller words that case for itself."""

    __slots__ = ("wall", "cpu", "_wall_at", "_cpu_at")

    def __init__(self):
        self.wall = 0.0
        self.cpu = 0.0
        self._wall_at = None
        self._cpu_at = None

    @staticmethod
    def _child_cpu():
        """CPU seconds this process's waited-for children have consumed, user
        plus system — the whole cost of a child, since a run that spends its
        time in the kernel is computing just as much as one in user space."""
        usage = resource.getrusage(resource.RUSAGE_CHILDREN)
        return usage.ru_utime + usage.ru_stime

    def __enter__(self):
        self._wall_at = time.monotonic()
        self._cpu_at = self._child_cpu()
        return self

    def __exit__(self, exc_type, exc, tb):
        wall_at, cpu_at = self._wall_at, self._cpu_at
        if wall_at is None or cpu_at is None:
            raise RuntimeError("ChildRunTiming exited without being entered")
        self.wall = max(time.monotonic() - wall_at, 0.0)
        self.cpu = max(self._child_cpu() - cpu_at, 0.0)
        return False

    @property
    def ratio(self):
        """wall / cpu, or None when no child CPU was measurable."""
        return self.wall / self.cpu if self.cpu > 0 else None


def unit_run_wall_vs_cpu_warnings(tier, client, timing,
                                  factor=WALL_VS_CPU_FACTOR):
    """§S4/AC6b — the envelope `warnings[]` fragment for a `unit` run that spent
    its wall clock waiting: `[]` or exactly one `{code, detail}`, in the shape
    `preflight_cycle_warnings` returns its finding, so a call site adds it to
    the warnings it already carries and changes nothing else.

    ONE definition for the fleet: five clients reach this, and a consumer
    matches on `UNIT_RUN_WALL_EXCEEDS_CPU_CODE`, so `client` (this client's own
    name — its own fact, like the declaration surface it hands
    `add_tier_verbs`) is what tells a reader of the board WHICH stack waited.

    `tier` is the tier the caller STATED, so an untiered run (`tier=None`) and
    every tier but `unit` return `[]` without measuring anything twice. A run
    with no wall time at all — nothing was bracketed — is not a finding
    either."""
    if tier != WALL_VS_CPU_TIER or timing is None or timing.wall <= 0.0:
        return []
    if timing.wall < factor * timing.cpu:
        return []
    ratio = timing.ratio
    measured = (f"{ratio:.1f}x" if ratio is not None
                else "no child CPU was measurable at all")
    return [{
        "code": UNIT_RUN_WALL_EXCEEDS_CPU_CODE,
        "detail": (f"{client} {tier}: this run spent {timing.wall:.3f}s of "
                   f"wall time against {timing.cpu:.3f}s of child CPU "
                   f"({measured}, at or over the {factor:g}x mark) — a "
                   f"{tier} run that spends its time WAITING is taking a "
                   f"dependency its tier does not name (a process, a socket, "
                   f"a live service, or the clock itself). Reclassify the "
                   f"run, or find what it waits on; it is reported either "
                   f"way, because which tier these tests belong to is the "
                   f"project's call and not this client's"),
    }]


# \u2500\u2500 THE SHARED RUN PATH \u2014 open, stream live, narrate, finalize \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
#
# Every suite-running verb of every stack client walks the same four steps,
# and they live HERE so a stack contributes only the two facts that are its
# own: how a completed test reads in its runner's output (the `recognise`
# callable) and its best-known total.
#
#   1. `open_run` \u2014 `POST /api/v2/runs/start` BEFORE the suite is spawned, so
#      the board draws the running card for the whole span.
#   2. `run_streamed` \u2014 the runner's combined output reaches stderr and the
#      `--log` file AS IT IS PRODUCED, while the returned capture stays
#      byte-identical to what a capture-after-exit would have held (the
#      parsers that read it afterwards see no difference).
#   3. `RunNarrator` \u2014 throttled `running N/M` heartbeats while in flight.
#   4. `close_narration` \u2014 the final `ran M/M`, whatever the throttle last
#      allowed, then `ingesting\u2026` ahead of the ingest POST itself.

RUN_START_PATH = "/api/v2/runs/start"
# The client's own close of a run it opened and can no longer file: `POST
# /api/v2/runs/<runId>/abort {projectKey, agentId, reason}`. Filled in per run
# by `run_abort_path` and posted ONLY by `abort_run`, below.
RUN_ABORT_PATH = "/api/v2/runs/{run_id}/abort"
RUN_LIFECYCLE_UNAVAILABLE_CODE = "run-lifecycle-unavailable"
RUN_LEFT_OPEN_CODE = "run-left-open"
RUN_ABORTED_CODE = "run-aborted"
RUN_MAY_BE_FILED_CODE = "run-may-be-filed"
INGESTING_MESSAGE = "ingesting\u2026"
NARRATION_LABEL_JOINER = " \u00b7 "


class RunNarrator:
    """Throttled in-run `running N[/M]` narration, shared by every stack.

    `post(message)` delivers one heartbeat message; it is best-effort, so any
    failure it raises is reported once on stderr and never reaches the wrapped
    run. `recognise(line)` is the stack's own reading of one output line: a
    bool (is it one completed test/class?) or a `(completed, label)` pair,
    where a non-None `label` replaces the current file/class shown after the
    count (`running 1843/2936 \u00b7 roadmap.test.ts`) whether or not that line
    completed anything.

    `total` is an int or a zero-arg callable re-read at every post; at or below
    zero it is unknown and the denominator is dropped (`running N`). A known
    total is clamped to at least the completed count, so M never reads below N.
    `unit` names what the count counts when it is not tests (mvn's `classes`)
    and follows the count: `running N/M classes`.

    Throttle: the first update fires once `min_seconds` have passed since the
    first completion OR `min_completions` have accumulated; each later one
    needs the same distance past the last POSTED update. `finish()` posts the
    final count unconditionally and without the label: `ran <counted>/<M>`,
    what was actually observed over the best-known total, so a run that
    stopped short never claims the whole suite ran (`ran N/N` when no total
    was ever known)."""

    def __init__(self, post, recognise, total: "int | Callable[[], int]" = 0,
                 min_seconds=None, min_completions=10, unit=None):
        self._post = post
        self._recognise = recognise
        self._total = total
        self._unit_suffix = f" {unit}" if unit else ""
        self._min_seconds = (SETTINGS.narrator_seconds if min_seconds is None
                             else min_seconds)
        self._min_completions = min_completions
        self._count = 0
        self._label = None
        self._first_seen = None   # monotonic ts of the first completion
        self._posted_at = None    # monotonic ts of the last posted update
        self._posted_count = 0
        self._post_failed = False

    @property
    def count(self):
        """Completions observed so far."""
        return self._count

    def observe(self, line):
        """Feed one line of the runner's output."""
        verdict = self._recognise(line)
        if isinstance(verdict, tuple):
            completed, label = verdict
            if label is not None:
                self._label = label
        else:
            completed = verdict
        if completed:
            self._advance(self._count + 1)

    def reach(self, completed):
        """Move the count on to `completed`, counted outside the runner's
        output (a stream's `test-end`s so far), under the same throttle as
        an observed line; a count that has not moved on posts nothing."""
        if completed > self._count:
            self._advance(completed)

    def finish(self):
        """Post the final count \u2014 always, with no label: the completions
        observed over the best-known total (`ran N/M`), or over themselves when
        no total was ever known (`ran N/N`)."""
        total = self._resolved_total()
        final = total if total > 0 else self._count
        self._deliver(f"ran {self._count}/{final}{self._unit_suffix}")

    def say(self, message):
        """Post one message outside the throttle, as best-effort as the rest."""
        self._deliver(message)

    def _resolved_total(self):
        total = self._total() if callable(self._total) else self._total
        total = total or 0
        return max(total, self._count) if total > 0 else 0

    def _advance(self, count):
        now = time.monotonic()
        self._count = count
        if self._first_seen is None:
            self._first_seen = now
        since = now - (self._posted_at if self._posted_at is not None
                       else self._first_seen)
        if (since < self._min_seconds
                and self._count - self._posted_count < self._min_completions):
            return
        total = self._resolved_total()
        message = (f"running {self._count}/{total}" if total > 0
                   else f"running {self._count}") + self._unit_suffix
        if self._label:
            message += NARRATION_LABEL_JOINER + self._label
        if self._deliver(message):
            self._posted_at, self._posted_count = now, self._count

    def _deliver(self, message):
        """Post `message`; True when it was delivered. Narration must never
        fail the run it reports on, so a failing post is caught \u2014 and said
        once on stderr, never silently \u2014 and the next completion retries."""
        try:
            self._post(message)
        except (Exception, SystemExit) as exc:  # the poster may sys.exit on a refused POST
            if not self._post_failed:
                self._post_failed = True
                print(f"[crucible] WARN: narration heartbeat not delivered "
                      f"({exc!r}) \u2014 the run continues", file=sys.stderr)
            return False
        return True


def narration_poster(post_fn, project_key, agent_id, identity=None):
    """The `post(message)` a client hands its `RunNarrator`: one role-OPTIONAL
    heartbeat per message (`GatedRunIdentity.PATH`, the body its `open_payload`
    builds, with no cycle \u2014 a tick never re-declares a binding), so a tick
    never re-declares nor blanks the role the agent registered with. Under a
    gated `identity`, every tick's response is observed: a tick that RE-CREATES
    a pruned row makes that row this run's to clean up (CR-CRU-056)."""
    body = _core.GatedRunIdentity(agent_id)

    def _post(message):
        resp = post_fn(_core.GatedRunIdentity.PATH,
                       body.open_payload(project_key, message=message))
        if identity is not None:
            identity.observe(resp)
        return resp
    return _post


def close_narration(narrator):
    """The run has ended: land the final count, then say the result is being
    ingested \u2014 in that order, and both BEFORE the ingest POST, so the message
    follows the run to its end instead of keeping a stale count. Inert without
    a narrator (a run with no agent narrates nothing)."""
    if narrator is None:
        return
    narrator.finish()
    narrator.say(INGESTING_MESSAGE)


def run_lifecycle_unavailable_warning(error):
    """The structured warning for a run start the SERVER refused. Degradation
    is not failure (the evidence still lands), but it is never SILENT: the
    caller asked for a measured span and got a single-shot event instead."""
    return {
        "code": RUN_LIFECYCLE_UNAVAILABLE_CODE,
        "detail": (f"could not open a run lifecycle: {error} \u2014 fell back to a "
                   f"single-shot ingest, so this run is stored with the "
                   f"tool-reported duration_ms only (no startedAt, no "
                   f"server-computed runtime_ms)"),
    }


def run_left_open_warning(run_id, cause):
    """The structured warning for a run this client OPENED and then could not
    close. It names the settlement path precisely, because the alternative
    reading \u2014 "the run was lost" \u2014 is wrong and would send an operator hunting
    for a missing event. ONE wording for the fleet, built only by `abort_run`:
    an exit that files nothing first posts the client's own abort, and this
    warning rides its envelope when that abort itself failed (the board refused
    it, or could not be reached), so the server's own sweep still settles it."""
    # THE DETAIL NAMES NO CR AND NO ROUTE (CR-CRU-097 AC3a). This string is
    # emitted to the user in the AXI envelope on ANY project's board, so it
    # states what settles the run \u2014 the server's own auto-abort \u2014 and nothing
    # about our backlog. The lineage lives here: the client-side abort route
    # CR-CRU-017 \u00a7S2 designed now exists and `abort_run` posts it first; this
    # warning means that post did not settle the run.
    return {
        "code": RUN_LEFT_OPEN_CODE,
        "detail": (f"{cause} \u2014 run {run_id} was never closed by an ingest, "
                   f"and the client's abort of it was not accepted (refused, "
                   f"or the board could not be reached), so the server "
                   f"settles it with its own auto-abort \u2014 reason `agent "
                   f"died` as soon as this agent tombstones, else `abandoned` "
                   f"once the run is older than the `run_abandon_ms` limit "
                   f"the server resolves from the crucible.toml beside its "
                   f"database. The run is abandoned, not lost"),
    }


def run_left_open_help():
    """CR-CRU-048's rule \u2014 the state actually reached is "an open run is being
    settled by the server", so the next action is to WATCH that settlement and
    then re-run, never the verb's normal successor."""
    return ["status", "re-run the verb to record a fresh run"]


def run_aborted_warning(run_id, reason):
    """The structured warning for a run this client OPENED, could not file, and
    closed itself: the board settled it `aborted` with `reason`, so nothing is
    left open for the server's sweep."""
    return {
        "code": RUN_ABORTED_CODE,
        "detail": (f"run {run_id} was aborted: {reason} \u2014 nothing was "
                   f"ingested for it"),
    }


#: The board's refusals of an abort for a run that is no longer open, as its
#: run-close and abort answers word them (`resolveRunClose`, `handleRunAbort`, src/v2.ts).
_SETTLED_ABORT_REFUSAL = re.compile(r"\bHTTP 409\b.*(?:a settled run cannot be closed twice|settled before it could be aborted)")


def run_may_be_filed_warning(run_id, error):
    """The structured warning for a run whose ingest answer was lost with its
    connection and whose abort the board refused because the run is already
    settled: the board may have filed the run before the connection dropped,
    so it is not left open, and the client never saw its figures."""
    return {
        "code": RUN_MAY_BE_FILED_CODE,
        "detail": (f"the connection to the board was lost before it answered "
                   f"the ingest, and it refused the abort because the run is "
                   f"already settled ({error}) \u2014 the board may hold the run, "
                   f"filed before the connection dropped; read it back with "
                   f"`run {run_id}` or `runs --cycle <id>`. This envelope's "
                   f"figures are null because the client never saw the answer"),
    }


#: The reason a run a signal interrupted is aborted with, its `{signame}`
#: the signal's name (`SIGTERM`).
SIGNAL_ABORT_REASON = "{signame} interrupted the wrapped run"


def run_abort_path(run_id):
    """`RUN_ABORT_PATH` for ONE run."""
    return RUN_ABORT_PATH.format(run_id=urllib.parse.quote(str(run_id), safe=""))


def abort_run(post_fn, project_key, agent_id, run_id, reason, *,
              answer_lost=False):
    """Close a run this client opened and can no longer file: ONE `POST
    /api/v2/runs/<runId>/abort {projectKey, agentId, reason}` through the
    client's own `post_fn`, `reason` naming the exit that reached it.

    Returns the ONE warning that exit's envelope carries for the run:
    `run-aborted` when the board settled it, else `run-left-open` (the abort
    was refused or never reached the board, so the server's own sweep still
    settles the run). The fleet's every abort goes through here.

    `answer_lost` says the ingest's connection was lost before its answer
    arrived: a board that then refuses the abort because the run is already
    settled may have filed it, and the warning says so instead
    (`run_may_be_filed_warning`)."""
    resp = post_fn(run_abort_path(run_id),
                   {"projectKey": project_key, "agentId": agent_id,
                    "reason": reason}) or {}
    _core._settle_gated_run(run_id)
    if resp.get("ok"):
        print(f"[crucible] run {run_id} aborted: {reason}", file=sys.stderr)
        return run_aborted_warning(run_id, reason)
    error = resp.get("error") or "the board did not settle it"
    if answer_lost and _SETTLED_ABORT_REFUSAL.search(error):
        print(f"[crucible] WARN: run {run_id} is already settled on the board "
              f"\u2014 it may have filed the run before the connection dropped",
              file=sys.stderr)
        return run_may_be_filed_warning(run_id, error)
    print(f"[crucible] WARN: the abort of run {run_id} was not accepted "
          f"({error}) \u2014 it is left to the server's auto-abort", file=sys.stderr)
    return run_left_open_warning(
        run_id, f"{reason} (the abort answered: {error})")


def no_report_left_open_warnings(run_id, artifact, *, post_fn, project_key,
                                 agent_id):
    """The run-closing step a suite verb takes when its runner produced no
    `artifact`, so nothing will ever file the run it opened: `abort_run`'s one
    warning, or `[]` when no run was opened (a single-shot run leaves nothing
    on the board to settle)."""
    if not run_id:
        return []
    return [abort_run(
        post_fn, project_key, agent_id, run_id,
        f"the runner produced no {artifact}, so there was nothing to ingest")]


def junit_testcase_count(paths):
    """The number of `<testcase>` elements across the JUnit reports at
    `paths` \u2014 the result count of a run whose report is decoded by the BOARD,
    taken before that report is offered to it.

    `None` when a report cannot be read or parsed: the count is then unknown,
    so `ran_nothing` cannot claim the run ran nothing, and the report goes to
    the board as it stands (whose own decoder names what is wrong with it)."""
    totals = junit_totals(paths)
    return None if totals is None else totals[0]


def junit_totals(paths):
    """`(total, passed, failed, pending)` across the `<testcase>` elements of
    the JUnit reports at `paths`, each case judged as the board's JUnit
    decoder judges it: a `<failure>` or `<error>` child fails it, else a
    `<skipped>` child leaves it pending, else it passed.

    `None` when a report cannot be read or parsed, as `junit_testcase_count`
    answers: the totals are then unknown."""
    total = failed = pending = 0
    for path in paths:
        try:
            # pi-lens-ignore: opengrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse, Semgrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse — parses the JUnit report the local runner just wrote; the clients are stdlib-only
            root = ET.parse(path).getroot()  # noqa: S314
        except (ET.ParseError, OSError) as exc:
            print(f"[crucible] WARN: could not count the results in {path} "
                  f"({exc}) \u2014 it is filed as it stands", file=sys.stderr)
            return None
        for case in root.iter("testcase"):
            total += 1
            tags = {child.tag for child in case}
            failed += bool(tags & {"failure", "error"})
            pending += "skipped" in tags and not tags & {"failure", "error"}
    return total, total - failed - pending, failed, pending


def junit_non_skipped_count(paths):
    """The number of `<testcase>` elements carrying no `<skipped>` child across
    the JUnit reports at `paths` \u2014 the cases a run actually ran, taken before
    its reports are offered to the board.

    `None` when a report cannot be read or parsed, as `junit_testcase_count`
    answers: the count is then unknown."""
    count = 0
    for path in paths:
        try:
            # pi-lens-ignore: opengrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse, Semgrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse — parses the JUnit report the local runner just wrote; the clients are stdlib-only
            root = ET.parse(path).getroot()  # noqa: S314
        except (ET.ParseError, OSError) as exc:
            print(f"[crucible] WARN: could not count the results in {path} "
                  f"({exc}) \u2014 it is filed as it stands", file=sys.stderr)
            return None
        count += sum(1 for case in root.iter("testcase")
                     if case.find("skipped") is None)
    return count


def junit_case_sources(paths):
    """Each `<testcase>` across the JUnit reports at `paths`, in report order
    and walked as `junit_testcase_count` walks them, as `(name, stem)`: the
    case's `name` (`"?"` when it has none), and the stem of its `classname`,
    else its `file` \u2014 a backslash read as `/`, the basename without its
    extension, `None` when that is empty or the case carries neither.

    `None` when a report cannot be read or parsed, as `junit_testcase_count`
    answers: the cases are then unknown."""
    cases = []
    for path in paths:
        try:
            # pi-lens-ignore: opengrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse, Semgrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse — parses the JUnit report the local runner just wrote; the clients are stdlib-only
            root = ET.parse(path).getroot()  # noqa: S314
        except (ET.ParseError, OSError) as exc:
            print(f"[crucible] WARN: could not read the cases in {path} "
                  f"({exc}) \u2014 it is filed as it stands", file=sys.stderr)
            return None
        for case in root.iter("testcase"):
            source = (case.get("classname") or case.get("file") or "")
            base = os.path.basename(source.replace("\\", "/"))
            cases.append((case.get("name") or "?",
                          os.path.splitext(base)[0] or None))
    return cases


# The health route the shared ingest reads before it sends, and the board
# version from which a board decodes the reports the clients send inline.
INGEST_HEALTH_PATH = "/api/health"
INGEST_CODEC_VERSION_FLOOR = "0.4.0"
INGEST_RUNS_PATH = "/api/v2/runs"
INGEST_BODY_LIMIT_KEY = "ingest_body_bytes"
_HTTP_413 = re.compile(r"^HTTP 413\b")


def _read_report_texts(paths):
    """`(texts, None)`: each report file's text, in path order \u2014 or
    `(None, refusal)`: the refusal before sending that names the first path
    that could not be read (a directory where the file should be, a file
    without read permission)."""
    texts = []
    for path in paths:
        try:
            with open(path, encoding="utf-8", errors="replace") as handle:
                texts.append(handle.read())
        except OSError as exc:
            reason = exc.strerror or type(exc).__name__
            return None, (f"the report {path} could not be read ({reason}); "
                          f"nothing was sent")
    return texts, None


def _ingest_health_refusal(health, codec, coverage_codec):
    """(PURE) Why the board whose health is `health` cannot take this run's
    reports \u2014 its health unreadable, or it decodes no codec the run needs \u2014
    or `None` when it can."""
    if not isinstance(health, dict) or health.get("ok") is False:
        error = health.get("error") if isinstance(health, dict) else None
        return (f"the board's {INGEST_HEALTH_PATH} could not be read "
                f"({error or 'no error was given'}), so nothing shows that it "
                f"decodes this run's reports; nothing was sent")
    version = health.get("version") or "an unstated version"
    codecs = health.get("codecs")
    needed = [("test", codec)]
    if coverage_codec is not None:
        needed.append(("coverage", coverage_codec))
    if not isinstance(codecs, dict):
        lacking = [name for _kind, name in needed]
    else:
        lacking = [name for kind, name in needed
                   if not (isinstance(codecs.get(kind), list)
                           and name in codecs[kind])]
    if not lacking:
        return None
    return (f"the board (version {version}) does not decode "
            f"{', '.join(f'`{name}`' for name in lacking)} reports: the client "
            f"sends its reports for the board to decode, which needs a board of "
            f"version {INGEST_CODEC_VERSION_FLOOR} or later; nothing was sent")


def _ingest_body_limit(health):
    """(PURE) Health's `limits.ingest_body_bytes`, or `None` when health
    advertises no limit."""
    limits = health.get("limits")
    limit = (limits.get(INGEST_BODY_LIMIT_KEY)
             if isinstance(limits, dict) else None)
    if isinstance(limit, bool) or not isinstance(limit, int):
        return None
    return limit


def ingest_reports(post_fn, get_fn, *, stack, project_key, agent_id, codec,
                   report_paths, raw=None, coverage_codec=None,
                   coverage_paths=(), tier=None, context=None, run_id=None,
                   release=None, runner_exit=None, framework=None):
    """The one ingest of a run's reports: the board's health is read first,
    once, through `get_fn`, and the run is refused before anything is sent when
    that health cannot be read, when it names no codec the run needs (the
    refusal names its `version` and the version floor), when a report or
    coverage file cannot be read (the refusal names its path), or when the
    body as `post_ingest` stamps it is larger than `limits.ingest_body_bytes`.

    Otherwise ONE `POST /api/v2/runs` goes out through `post_ingest`, carrying
    `codec`, `data` (each report's text, in path order), `coverage` when a
    coverage codec and its reports are given, `raw`, and `tier`, `context`,
    `runId`, `release`, `runnerExit` and `framework` when given; the board's
    answer is returned, a 413 reported naming `ingest_body_bytes`.

    A refusal before sending answers `{ok: False, error, warnings}`; with a
    run open it is aborted through `abort_run`, the refusal its reason, and
    `warnings` carries the warning that abort produced.

    On every path it returns by it prints the run's one human ingest line on
    stderr (`_print_ingest_line`), the last line it prints: after a refusal's
    `[crucible] ERROR:` line and, with a run open, after the abort's line."""
    measures_coverage = coverage_codec is not None and bool(coverage_paths)
    health = get_fn(INGEST_HEALTH_PATH)
    refusal = _ingest_health_refusal(
        health, codec, coverage_codec if measures_coverage else None)
    payload = None
    data = coverage_data = None
    if refusal is None:
        data, refusal = _read_report_texts(report_paths)
    if refusal is None and measures_coverage:
        coverage_data, refusal = _read_report_texts(coverage_paths)
    if refusal is None:
        payload = {"projectKey": project_key, "agentId": agent_id,
                   "codec": codec, "data": data}
        if measures_coverage:
            payload["coverage"] = {"codec": coverage_codec,
                                   "data": coverage_data}
        optional = (("raw", raw), ("tier", tier), ("context", context),
                    ("runId", run_id), ("runnerExit", runner_exit))
        payload.update({key: value for key, value in optional
                        if value is not None})
        limit = _ingest_body_limit(health)
        if limit is not None:
            # Measured as `post_ingest` stamps the body and `http_request`
            # encodes it.
            stamped = {**payload, "stack": stack}
            if framework:
                stamped["framework"] = framework
            if release:
                stamped["release"] = release
            size = len(json.dumps(stamped).encode())
            if size > limit:
                refusal = (f"the run's ingest body is {size} bytes, over the "
                           f"board's {INGEST_BODY_LIMIT_KEY} limit of {limit}; "
                           f"nothing was sent")
    if refusal is not None:
        print(f"[crucible] ERROR: {refusal}", file=sys.stderr)
        warnings = ([abort_run(post_fn, project_key, agent_id, run_id, refusal)]
                    if run_id else [])
        resp = {"ok": False, "error": refusal, "warnings": warnings}
    else:
        resp = _core.post_ingest(post_fn, INGEST_RUNS_PATH, payload, stack=stack,
                                 release=release, **_framework_kwarg(framework))
        error = resp.get("error") if isinstance(resp, dict) else None
        if isinstance(error, str) and _HTTP_413.match(error):
            resp = {**resp, "error": (
                f"{error} \u2014 the body was larger than the board's "
                f"{INGEST_BODY_LIMIT_KEY} limit")}
    if not (isinstance(resp, dict) and resp.get("ok")):
        # The reports stay where they are, to be filed again (`resend`).
        _core.note_unfiled_reports(agent_id, report_paths)
    _print_ingest_line(resp, codec)
    return resp


def close_stream(post_fn, *, stack, project_key, agent_id, run_id, codec,
                 raw=None, coverage_codec=None, coverage_paths=(), tier=None,
                 context=None, release=None, runner_exit=None, framework=None):
    """Close an open run whose record is the stream its relay sent: ONE `POST
    /api/v2/runs` through `post_ingest` carrying `runId`, `codec` and no
    `data`, with the coverage report inline when one is given, `raw`, `tier`,
    `context`, `release`, `runnerExit` and `framework`. A close the board
    refuses is followed by the abort `post_ingest` makes. Prints the run's
    ingest line and returns the board's answer."""
    payload = {"projectKey": project_key, "agentId": agent_id,
               "codec": codec, "runId": run_id}
    if coverage_codec is not None and coverage_paths:
        coverage_data, unreadable = _read_report_texts(coverage_paths)
        if unreadable is None:
            payload["coverage"] = {"codec": coverage_codec, "data": coverage_data}
        else:
            print(f"[crucible] WARN: {unreadable}; the run is closed with no "
                  f"coverage", file=sys.stderr)
    optional = (("raw", raw), ("tier", tier), ("context", context),
                ("runnerExit", runner_exit))
    payload.update({key: value for key, value in optional if value is not None})
    resp = _core.post_ingest(post_fn, INGEST_RUNS_PATH, payload, stack=stack,
                             release=release, **_framework_kwarg(framework))
    error = resp.get("error") if isinstance(resp, dict) else None
    if isinstance(error, str) and _HTTP_413.match(error):
        resp = {**resp, "error": (
            f"{error} — the body was larger than the board's "
            f"{INGEST_BODY_LIMIT_KEY} limit")}
    _print_ingest_line(resp, codec)
    return resp


def _framework_kwarg(framework):
    """(PURE) `post_ingest`'s `framework` keyword when the run names one,
    and nothing otherwise, so a client that names none calls it as before."""
    return {"framework": framework} if framework else {}


def _print_ingest_line(resp, codec):
    """Print a run's human ingest line on stderr from the board's answer: its
    `run` block's figures (`None` without one), the coverage axes it kept,
    and its error when it carries one."""
    run, answer = filed_run(resp), resp if isinstance(resp, dict) else {}
    coverage = run.get("coverage")
    coverage = coverage if isinstance(coverage, dict) else {}
    cov_line = "".join(
        f" {label}={coverage[key].get('percent')}%"
        for key, label in (("lines", "lines"), ("functions", "funcs"))
        if isinstance(coverage.get(key), dict))
    error = f" error={answer['error']}" if answer.get("error") else ""
    print(f"ingest: ok={answer.get('ok')} codec={codec} "
          f"passed={run.get('passed')} failed={run.get('failed')} "
          f"pending={run.get('pending')} total={run.get('total')} "
          f"files={run.get('files')}{cov_line}{error}", file=sys.stderr)


def filed_run(resp):
    """(PURE) The `run` block of the board's ingest answer, `{}` when the run
    was not filed (refused, unreachable, too large) and so has no figures."""
    run = resp.get("run") if isinstance(resp, dict) else None
    return run if isinstance(run, dict) else {}


#: The figures a run envelope's `run:` block states, in order.
RUN_FIGURE_KEYS = ("passed", "failed", "pending", "total", "files")


def _coverage_row(kept_file):
    """(PURE) One file of a `coverage` block from the board's kept file
    `{path, lines, functions?}`: every figure the board's own, the three
    function keys null for a file with no functions axis."""
    lines = kept_file["lines"]
    functions = kept_file.get("functions")
    functions = functions if isinstance(functions, dict) else {}
    return {"file": kept_file["path"],
            "linesPercent": lines.get("percent"),
            "linesCovered": lines.get("covered"),
            "linesTotal": lines.get("total"),
            "functionsPercent": functions.get("percent"),
            "functionsCovered": functions.get("covered"),
            "functionsTotal": functions.get("total")}


def _run_files(file_count, files):
    """(PURE) Whether `file_count` and `files` are a run's files as the board
    answers them: an integer that is not a boolean, and a list whose every
    entry is an object with a string `path` and an object `lines`."""
    return (isinstance(file_count, int) and not isinstance(file_count, bool)
            and isinstance(files, list)
            and all(isinstance(entry, dict)
                    and isinstance(entry.get("path"), str)
                    and isinstance(entry.get("lines"), dict)
                    for entry in files))


def coverage_block(kept, file_count, files, event):
    """(PURE) The `coverage` block a run's envelope states from what the
    board kept for the run, or None when it kept no coverage. Never raises.

    `kept` is the run's kept coverage (`lines` and, when it has any,
    `functions`, each `{total, covered, percent}`), `file_count` how many
    files the run has, `files` its least covered files as the board answers
    them (each `{path, lines, functions?}`) and `event` the run's id.

    The block holds `lines` and `functions`, each the axis's percent
    (`functions` absent with no functions axis). When `file_count` and
    `files` are the run's files (an integer that is not a boolean, and a list
    whose every entry is an object with a string `path` and an object
    `lines`), `event` (null when the id is not a string), `fileCount`,
    `moreFiles` (the count less the rows listed, never below 0) and `files`
    follow, one row per file in the board's order. Every figure is the
    board's own: nothing is recomputed, rounded or re-sorted."""
    kept = kept if isinstance(kept, dict) else {}
    block = {axis: kept[axis].get("percent")
             for axis in ("lines", "functions")
             if isinstance(kept.get(axis), dict)
             and isinstance(kept[axis].get("percent"), (int, float))
             and not isinstance(kept[axis].get("percent"), bool)}
    if not block:
        return None
    if _run_files(file_count, files):
        block.update({"event": event if isinstance(event, str) else None,
                      "fileCount": file_count,
                      "moreFiles": max(file_count - len(files), 0),
                      "files": [_coverage_row(entry) for entry in files]})
    return block


#: How `run` is told how many of a run's files to list.
RUN_FILES_USAGE = "run <event-id> --files <n>|all"


def run_files_query(value):
    """(PURE) The query of the read that lists a stored run's coverage files,
    for the `--files` value `run` was given: `(query, None)`, or `(None,
    error)` for a value the verb refuses.

    `all` asks for every file, and ASCII digits alone of any length that are
    not all zeros (`03` is 3) for that many of the least covered. Anything
    else is refused, the error naming the flag and the value given."""
    if value == "all":
        return "?depth=coverage", None
    if (isinstance(value, str) and value.isascii() and value.isdigit()
            and value.lstrip("0")):
        return f"?depth=coverage&files={value.lstrip('0')}", None
    return None, (f"--files {value!r} is neither `all` nor a whole number of "
                  f"at least 1: {RUN_FILES_USAGE}")


def stored_run_coverage(get_fn, path, query, event, event_id):
    """The `coverage` block `run` states for a stored run, as `(block, error)`.

    `event` is the run's `?depth=suites` record, `path` its record's path on
    the board, `query` the coverage read's (`run_files_query`) and `event_id`
    the id that was asked for. Only a test run whose record carries an integer
    `coverageFileCount` (not a boolean) has files to list: any other run sends
    no request and answers `(None, None)`.

    Such a run's files are read with `get_fn(path + query)`. The block is
    `coverage_block` of the record's stored coverage (its percents), the
    count and the files that read answered, and `event_id`. A read that fails
    (the board not reached, an HTTP error, or an answer without both a
    well-formed `event.coverageFileCount` and `event.coverageFiles`) answers
    `(None, error)`, so a run is never stated with a file list that could not
    be read."""
    count = event.get("coverageFileCount")
    if (event.get("kind") != "test" or not isinstance(count, int)
            or isinstance(count, bool)):
        return None, None
    refusal = f"could not read the coverage files of run {event_id}"
    resp = get_fn(f"{path}{query}")
    resp = resp if isinstance(resp, dict) else {}
    if not resp.get("ok"):
        return None, f"{refusal}: {resp.get('error')}"
    read = resp.get("event")
    read = read if isinstance(read, dict) else {}
    file_count, files = read.get("coverageFileCount"), read.get("coverageFiles")
    if not _run_files(file_count, files):
        return None, f"{refusal}: the board's answer does not carry them"
    return coverage_block(event.get("coverage"), file_count, files,
                          event_id), None


def add_coverage_run(rows, suite, stack, envelope):
    """Append to `rows` the `coverageRuns` row of one run a gate read, when
    the run's `envelope` carried a `coverage` block: `suite` (what the gate
    calls the run), `stack`, then the block's own keys in the block's order.
    A run whose envelope carried no block adds nothing."""
    block = envelope.get("coverage") if isinstance(envelope, dict) else None
    if isinstance(block, dict):
        rows.append({"suite": suite, "stack": stack, **block})


def emit_run_axi(verb, resp, context, emit_fn, *, ok=None, help_steps=None,
                 warnings=(), fields=None, coverage=False):
    """Emit the envelope of a run a client filed, through the client's own
    `context` and emit function `emit_fn(verb, ok, result_fields, context,
    warnings)`; returns what `emit_fn` returns.

    Its `run:` block is the board's ingest answer (`filed_run`): `passed`,
    `failed`, `pending`, `total` and `files`, each an int or null. A run that
    was not filed (refused, unreachable, too large, its answer lost) states no
    figures: each is null beside the envelope's `error`, the answer's own.
    `help` is the caller's `help_steps` (a state-derived next step), else the
    verb's `HELP_STEPS` entry. The caller's `fields` follow `help`, in their
    order; with `coverage`, the answer's `coverage` block (`coverage_block`:
    the kept lines and functions percents, then the run's id, its file count
    and its least covered files when the answer's `run` carries them) follows
    them, absent when the board kept none (it discards a red run's coverage)
    and for a caller that does not ask. The answer's `warnings[]` join the
    caller's `warnings`, after them. `ok` overrides the envelope's verdict
    (default: the answer's `ok`); a gate's lone run takes the gate's verdict
    (`_lone_gate_verdict`).

    The client builds `context`, so the cycle it echoes (`echoed_cycle_id`)
    stays the client's."""
    filed = filed_run(resp)
    run = {key: (filed.get(key) if isinstance(filed.get(key), int)
                 and not isinstance(filed.get(key), bool) else None)
           for key in RUN_FIGURE_KEYS}
    result_fields = {"run": run,
                     "help": help_steps or _core.HELP_STEPS.get(verb, ["status"])}
    result_fields.update(fields or {})
    if coverage:
        block = coverage_block(filed.get("coverage"),
                               filed.get("coverageFileCount"),
                               filed.get("coverageFiles"), resp.get("event"))
        if block is not None:
            result_fields["coverage"] = block
    err = resp.get("error")
    if err is not None:
        result_fields["error"] = err
    board_warnings = [w for w in (resp.get("warnings") or [])
                      if isinstance(w, dict)]
    ok, all_warnings = _lone_gate_verdict(
        resp, bool(resp.get("ok")) if ok is None else ok,
        list(warnings or []) + board_warnings)
    return emit_fn(verb, ok, result_fields, context, all_warnings)


def _lone_gate_verdict(resp, ok, warnings):
    """Answer the `(ok, warnings)` of a run's envelope. Most runs keep them as
    they are. A gate's lone whole-suite call is the gate's whole answer: the
    core's `_lone_gate_stack` names the gate's stack while it runs. When that
    run was filed and fails the composed gate's rule (`_run_outcome`, read at
    the exit `verb_exit(0, resp)`), it answers not ok. It also carries that
    rule's warning, in the composed gate's words, unless it already carries a
    warning with that code. A run that was not filed is left as it is."""
    stack = _core._lone_gate_stack
    if stack is None or not resp.get("ok"):
        return ok, warnings
    passed, code, detail = _core._run_outcome(
        verb_exit(0, resp), _core._suite_counts(resp), None)
    if passed:
        return ok, warnings
    if not any(isinstance(warning, dict) and warning.get("code") == code
               for warning in warnings):
        warnings = warnings + [
            _core._whole_suite_warning(code, stack, (), detail)]
    return False, warnings


COVERAGE_NOT_MEASURED_CODE = "coverage-not-measured"


def coverage_not_measured_warning(where):
    """The warning a `--coverage` run carries when it left no coverage report
    to send: the run is filed with no coverage at all."""
    return {"code": COVERAGE_NOT_MEASURED_CODE,
            "detail": (f"--coverage was requested, and {where}: no coverage "
                       f"report was sent, so this run is filed with no "
                       f"coverage")}


def ran_nothing(exit_code, total):
    """(PURE) A runner that exited non-zero and whose report holds ZERO results
    ran nothing: the report EXISTS (what Playwright writes when it cannot
    start), but there is no result in it to file. Such a run takes the same
    exit as a runner that wrote no report at all (`emit_ran_nothing`).

    A runner that exits 0 with zero results, and a report whose count is
    unknown (`total` None), are NOT this shape: they are filed as before."""
    return bool(exit_code) and total == 0


def runner_exit_code(returncode):
    """(PURE) The exit a shell reports for a `subprocess` return code: a
    runner killed by a signal (a negative return code) is `128 + <signal>`,
    so SIGKILL is `137`; every ordinary exit is returned unchanged. This is
    the value a client sends as `runnerExit`."""
    return 128 - returncode if returncode < 0 else returncode


#: The board's warning on a stream close whose record cannot be trusted
#: (CR-CRU-200): a run so flagged never exits green.
STREAM_INCOMPLETE_CODE = "stream-incomplete"


def verb_exit(runner_exit, response):
    """(PURE) The exit of a verb that ran a test runner and filed its run:
    1 when the runner exited non-zero, when the ingest `response` is not `ok`
    (refused, unreachable, too large), when its `warnings[]` carry
    `stream-incomplete`, or when the run it filed (`response["run"]`)
    records a failure; 0 only when none of these holds. Pending cases alone
    never make it non-zero."""
    if runner_exit:
        return 1
    if not (response or {}).get("ok"):
        return 1
    if any(isinstance(w, dict) and w.get("code") == STREAM_INCOMPLETE_CODE
           for w in response.get("warnings") or []):
        return 1
    run = response.get("run")
    failed = run.get("failed") if isinstance(run, dict) else None
    if isinstance(failed, int) and failed > 0:
        return 1
    return 0


#: The route a run whose runner wrote no report it could file is filed on
#: when it caught a tripwire hit: its counts and tree are stated outright.
PARSED_INGEST_PATH = "/api/v2/runs/parsed"


def file_leaked_run(post_fn, *, stack, project_key, agent_id, run_id=None,
                    raw=None, runner_exit=None, tier=None, context=None,
                    release=None, framework=None):
    """File a hermetic run that caught a tripwire hit but has no report to
    file, so the leak is never lost: ONE `POST /api/v2/runs/parsed` through
    `post_ingest`, with zero counts and an empty tree, closing `run_id` when
    given, carrying `raw`, `runnerExit`, `tier`, `context`, `release` and
    `framework` when given, and the run's `leaks` (stamped by `post_ingest`).
    The board appends the failing `tripwire` suite, so the run is red.

    Returns the board's answer, or None (nothing sent) when this run caught
    no hit: a run without one keeps its own no-report exit."""
    if not _core.pending_hermetic_run_leaks():
        return None
    payload = {"projectKey": project_key, "agentId": agent_id,
               "summary": {"total": 0, "passed": 0, "failed": 0,
                           "pending": 0, "duration_ms": 0},
               "tree": []}
    optional = (("raw", raw), ("tier", tier), ("context", context),
                ("runId", run_id), ("runnerExit", runner_exit))
    payload.update({key: value for key, value in optional if value is not None})
    resp = _core.post_ingest(post_fn, PARSED_INGEST_PATH, payload, stack=stack,
                             release=release, **_framework_kwarg(framework))
    _print_ingest_line(resp, "parsed")
    return resp


def emit_leaked_run(result, *, post_fn, emit_ingest, warnings=(), no_report=None,
                    **filing):
    """The exit of a hermetic run whose runner (its `CompletedProcess`
    `result`) wrote no report it could file, when it caught a tripwire hit:
    the run is filed through `post_fn` (`file_leaked_run`, `filing` its
    keywords but `raw` and `runner_exit`, read off `result`) and its envelope
    written through `emit_ingest(resp, warnings)`, `no_report` (the no-report
    warning, when given) after the caller's `warnings`. Returns the verb's
    exit code, or None when this run caught no hit and nothing was filed."""
    runner_exit = runner_exit_code(result.returncode)
    resp = file_leaked_run(post_fn, raw=getattr(result, "stdout", None) or None,
                           runner_exit=runner_exit, **filing)
    if resp is None:
        return None
    emit_ingest(resp, list(warnings) + ([no_report] if no_report else []))
    return verb_exit(runner_exit, resp)


def emit_ran_nothing(verb, artifact, exit_code, output, run_id, warnings=(),
                     *, post_fn, project_key, agent_id, subject=None,
                     emit=None):
    """The exit of a run `ran_nothing` describes \u2014 the no-report exit, never
    an ingest: the run this client opened is aborted
    (`no_report_left_open_warnings`: `run-aborted`, or `run-left-open` when
    the abort is refused), and ONE ok:false envelope carries the caller's
    `warnings` and the `no_report_warning` naming the runner's exit code and
    the tail of its `output`. Returns the exit code, never 0.

    `subject` is what the warning's detail says produced no report, when it
    is more than the verb (a client that runs one of several runners names
    the one that ran); unset, it is the verb.

    `emit(ok, fields, warnings, legacy_line)`, when given, is handed the
    envelope instead of it being written here: a caller that states several
    runs in one envelope of its own keeps this run's part of it."""
    closing = no_report_left_open_warnings(
        run_id, artifact, post_fn=post_fn, project_key=project_key,
        agent_id=agent_id)
    fields = {"help": _core.no_report_help(verb, artifact)}
    found = (list(warnings) + closing
             + [_core.no_report_warning(subject or verb, artifact, exit_code, output)])
    line = (f"[crucible] ERROR: the {verb} runner exited {exit_code} and its "
            f"{artifact} holds no results \u2014 nothing was filed")
    if emit is not None:
        emit(False, fields, found, line)
        return exit_code or 1
    _core.emit_axi(verb, False, fields,
             _core.axi_context(project_key, agent_id=agent_id), found, line)
    return exit_code or 1


class RunAbandoned(BaseException):
    """SIGINT/SIGTERM arrived while a WRAPPED run was in flight. Carries the
    signal number so the verb exits on the conventional 128+signum.

    A `BaseException`, as `KeyboardInterrupt` is: a best-effort `except
    Exception` on the way (a pre-flight lookup, a disk probe) must never
    swallow the signal and let the run carry on as if nothing had landed.

    When it escapes a gated-run bracket's body (`gated_run`), the bracket
    records what it closed on the way out: `agent_id` (the identity it opened
    and removed), `run_id` (the run `open_run` had opened inside it, already
    aborted \u2014 or filed, when the signal landed on its held ingest) and
    `warnings` (an abort's one warning; none for a filed run), so `run_verb`
    can report the exit without reaching back into the bracket."""

    def __init__(self, signum):
        super().__init__(f"run abandoned on {signal.Signals(signum).name}")
        self.signum = signum
        self.agent_id = None
        self.run_id = None
        self.warnings = []


class AbandonTrap:
    """The live state of one `abandon_trap`: its signal handler, and `held()`,
    the span a trapped signal must not cut in half.

    A step that creates something on the board and only
    learns it did from the board's ANSWER (the run identity's opening
    heartbeat) cannot be abandoned between the two: the board already holds
    the row, the client has no record of it, and the closing bracket removes
    nothing. A slow runner widens exactly that gap. Inside `held()` a signal
    is noted, not raised; it is raised as `RunAbandoned` the moment the span
    ends, once the step has recorded what it created. An untrapped run never
    installs the handler, so `held()` is then inert.

    `reported` turns True once a signal inside this trap's span has been
    turned into the exit's one `ok: false` envelope (or is on its way to
    it): a later signal then has nothing left to report."""

    def __init__(self):
        self._holding = 0
        self._pending = None
        self.reported = False

    def handle(self, signum, _frame):
        if self._holding:
            if self._pending is None:
                self._pending = signum
            return
        raise RunAbandoned(signum)

    @contextlib.contextmanager
    def held(self):
        self._holding += 1
        try:
            yield
        finally:
            self._holding -= 1
            if not self._holding and self._pending is not None:
                signum, self._pending = self._pending, None
                raise RunAbandoned(signum)


@contextlib.contextmanager
def abandon_trap(run_id):
    """Trap SIGINT/SIGTERM for as long as `run_id` names an OPEN run, turning
    the signal into a `RunAbandoned` the verb can report on. Outside a wrapped
    run (`run_id` None) this is inert and the default disposition stands \u2014
    there is nothing open to disclose. Yields the `AbandonTrap`, whose
    `held()` defers the signal across a step that must not be cut in half.

    The previous handlers are always restored, so the trap can never outlive
    the run it guards. A non-main thread cannot install handlers at all
    (`ValueError`); that is not a reason to fail a test run, so the wrap simply
    proceeds untrapped. The runner itself is reaped by `run_streamed`, which
    kills it before the exception propagates."""
    trap = AbandonTrap()
    if run_id is None:
        yield trap
        return

    previous = {}
    try:
        for sig in (signal.SIGINT, signal.SIGTERM):
            previous[sig] = signal.signal(sig, trap.handle)
    except ValueError:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
        yield trap
        return
    try:
        yield trap
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


def _emit_abandoned(verb, context, run_id, signum, warnings, closing):
    """The ONE ok:false envelope of an interrupted run: it names the signal and,
    when a run was open, the run and how it was settled (`closing`, its
    `abort_run` warning; None with a `run_id` when the run was filed).
    Returns the exit code, 128+signum."""
    if _core._gated_trap is not None:
        # Printed inside a gated bracket: its closing step must not print a
        # second one for a signal that lands after this.
        _core._gated_trap.reported = True
    signame = signal.Signals(signum).name
    warnings = list(warnings or [])
    if closing is None and run_id is None:
        fields = {"signal": signame}
        tail = "no run was open on the board"
    elif closing is None:
        fields = {"runId": run_id, "signal": signame}
        tail = f"run {run_id} was filed before the exit"
    else:
        settled = ("aborted" if closing["code"] == RUN_ABORTED_CODE
                   else "left open for the server's auto-abort")
        fields = {"runId": run_id, "signal": signame,
                  "help": run_left_open_help()}
        tail = f"run {run_id} {settled}"
        warnings.append(closing)
    _core.emit_axi(verb, False, fields, context, warnings,
             f"{verb}: ok=False \u2014 {signame} interrupted the run; {tail}")
    return 128 + signum


def emit_bracket_abandoned(verb, abandoned, context):
    """The exit of a signal that escaped a gated-run bracket: the bracket has
    already settled the run it opened (when it opened one) \u2014 filed by a held
    ingest, or aborted \u2014 and removed its identity, so all that is left is the
    one envelope. Returns 128+signum."""
    closing = abandoned.warnings[-1] if abandoned.warnings else None
    return _emit_abandoned(verb or "unknown", context, abandoned.run_id,
                           abandoned.signum, abandoned.warnings[:-1], closing)


def emit_run_abandoned(verb, project_key, agent_id, run_id, abandoned,
                       warnings=None, *, post_fn):
    """The signal path's ONLY output: the run it opened is closed through
    `abort_run` (reason naming the signal), then one ok:false envelope names
    the signal and the run, aborted or \u2014 when that abort failed \u2014 left to
    the server's auto-abort. Called from the verb's `except`, so the abort
    lands BEFORE a gated run's closing identity tombstone in its `finally`.
    Returns the exit code, 128+signum.

    CR-CRU-094 \u00a7S3 \u2014 `warnings` are the findings this run had ALREADY
    accumulated when the signal landed (the pre-flight `no-cycle` among them).
    The envelope here is built from a literal, so without them this one exit
    would print a warning on stderr and omit it from `warnings[]`; the
    two-channel guarantee holds on EVERY exit or on none.

    A run the board never opened (`run_id` None: the runner of a run whose
    `/runs/start` was refused or skipped, trapped by the gated bracket) has
    nothing to abort; the envelope then names the signal alone."""
    closing = None
    if run_id is not None:
        signame = signal.Signals(abandoned.signum).name
        closing = abort_run(post_fn, project_key, agent_id, run_id,
                            SIGNAL_ABORT_REASON.format(signame=signame))
    return _emit_abandoned(verb, _core.axi_context(project_key, agent_id=agent_id),
                           run_id, abandoned.signum, warnings, closing)


def open_run(post_fn, project_key, agent_id, stack, tier=None, context=None,
             *, release=None, framework=None):
    """Open the run BEFORE the suite is spawned. Returns `(run_id, warnings)`.

    A refusal degrades to single-shot with a warning naming the fallback. An
    `ok` answer that carries no runId is a server that simply did not open one
    (nothing failed, so there is nothing to report): the ingest is then the
    unchanged single-shot POST.

    \u00a7S1 \u2014 `release` rides the start body's TOP-LEVEL `release`, and a
    refused release run raises `ReleaseRunRefused` instead of degrading: its
    single-shot ingest would carry the same release and be refused in turn.

    `framework`, when the run names one, rides the start body beside `stack`."""
    payload = {"projectKey": project_key, "agentId": agent_id, "stack": stack}
    if framework:
        payload["framework"] = framework
    if tier:
        payload["tier"] = tier
    if context:
        payload["context"] = context
    if release:
        payload["release"] = release
    # Inside a gated bracket the board creates the run before its answer is
    # read, so the POST is held: a signal landing on it is raised once the run
    # is recorded, and the bracket aborts it.
    with _core._gated_held():
        resp = post_fn(RUN_START_PATH, payload) or {}
        run_id = resp.get("runId")
        if run_id:
            _core._note_gated_run(post_fn, project_key, agent_id, run_id)
    if run_id:
        print(f"[crucible] run started: {run_id}", file=sys.stderr)
        return run_id, []
    if resp.get("ok"):
        return None, []
    error = resp.get("error") or "the server opened no run"
    if release:
        raise _core.ReleaseRunRefused(release, error)
    print(f"[crucible] WARN: run lifecycle unavailable ({error}) \u2014 "
          f"single-shot ingest", file=sys.stderr)
    return None, [run_lifecycle_unavailable_warning(error)]


# How long an interrupted runner's process group is given to exit on SIGTERM
# before what is left of it is sent SIGKILL.
RUNNER_GROUP_GRACE_SECONDS = 2.0
_RUNNER_GROUP_POLL_SECONDS = 0.05


def _signal_runner_group(pgid, signum):
    """Send `signum` to every process in the runner's group. Returns False when
    no process is left in it (the group is already down), True otherwise;
    signal 0 is therefore the liveness probe."""
    try:
        os.killpg(pgid, signum)
    except ProcessLookupError:
        return False
    return True


def _take_down_runner_group(proc):
    """Take an interrupted runner's whole tree down: SIGTERM to its process
    group (the runner leads it, in a session of its own), SIGKILL to whatever
    is still in it after `RUNNER_GROUP_GRACE_SECONDS`, and the runner reaped.

    SIGINT/SIGTERM are blocked for the span, so a second Ctrl-C cannot cut
    the takedown in half and leave part of the tree alive; a signal that
    arrives meanwhile is delivered once the group is down."""
    pgid = proc.pid
    blocked = signal.pthread_sigmask(signal.SIG_BLOCK,
                                     {signal.SIGINT, signal.SIGTERM})
    try:
        deadline = time.monotonic() + RUNNER_GROUP_GRACE_SECONDS
        _signal_runner_group(pgid, signal.SIGTERM)
        while time.monotonic() < deadline:
            # Reap the runner as soon as it exits, so only a LIVE member
            # keeps the group answering the probe.
            proc.poll()
            if not _signal_runner_group(pgid, 0):
                break
            time.sleep(_RUNNER_GROUP_POLL_SECONDS)
        else:
            _signal_runner_group(pgid, signal.SIGKILL)
        proc.wait()
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, blocked)


def run_streamed(cmd, cwd, env, log_path, narrator=None, capture=False,
                 stdout_path=None):
    """Run `cmd`, streaming its combined stdout+stderr LIVE: every line goes to
    stderr and to `log_path` as the runner produces it, and to `narrator` for
    progress. Returns a `CompletedProcess` whose `stdout` is the whole capture,
    byte-identical to a capture-after-exit (the parsers read it unchanged).

    `stdout_path` splits the runner's output: its stdout is written to that
    file (a stream a relay follows) and only its stderr is echoed, logged,
    narrated and captured, the run always teed.

    stdout stays the client's envelope channel, so the echo is on stderr. With
    neither a log nor a narrator there is nothing to tee, and the runner
    inherits stdio \u2014 unless the caller reads the capture anyway (`capture`: a
    no-report fallback that ingests the runner's own words), in which case the
    run is teed exactly as above.

    In both cases the runner starts in a session of its own, so its whole tree
    is one process group. An interruption while it is live (a signal trap
    raising, a `KeyboardInterrupt` with no trap installed, or any other
    exception) takes that group down before it propagates
    (`_take_down_runner_group`), so no descendant is left behind. A runner
    that exits on its own is never signalled. The group no longer receives a
    terminal's Ctrl-C directly; the client does, and takes it down."""
    if not log_path and narrator is None and not capture and not stdout_path:
        with subprocess.Popen(cmd, cwd=cwd, env=env,
                              start_new_session=True) as proc:
            try:
                returncode = proc.wait()
            except BaseException:
                _take_down_runner_group(proc)
                raise
        return subprocess.CompletedProcess(cmd, returncode)
    lines = []
    with contextlib.ExitStack() as stack:
        log = None
        if log_path:
            try:
                log = stack.enter_context(open(log_path, "w"))
            except OSError as e:
                print(f"[crucible] WARN: could not write run log to {log_path}: {e}",
                      file=sys.stderr)
        split = (stack.enter_context(open(stdout_path, "w", encoding="utf-8"))
                 if stdout_path else None)
        proc = stack.enter_context(subprocess.Popen(
            cmd, cwd=cwd, env=env,
            stdout=split if split is not None else subprocess.PIPE,
            stderr=subprocess.PIPE if split is not None else subprocess.STDOUT,
            text=True, bufsize=1, start_new_session=True,
        ))
        stream = proc.stderr if split is not None else proc.stdout
        assert stream is not None  # stdout=PIPE always yields a stream
        echo = True
        try:
            for line in stream:
                lines.append(line)
                # \u00a7S3 \u2014 a closed stderr ends the echo, never
                # the run: the capture and the log keep going.
                if echo:
                    echo = _core.write_to_pipe("stderr", line)
                if log is not None:
                    log.write(line)
                    log.flush()
                if narrator is not None:
                    narrator.observe(line)
            # The runner's output can end before the runner does: the wait
            # stays inside the guard, so a signal that lands before it is
            # reaped still takes its group down.
            returncode = proc.wait()
        except BaseException:
            _take_down_runner_group(proc)
            raise
    out = "".join(lines)
    if log is not None:
        print(f"[crucible] run log \u2192 {log_path} ({len(out)} bytes)",
              file=sys.stderr)
    return subprocess.CompletedProcess(cmd, returncode, stdout=out)


@contextlib.contextmanager
def launched_axi_tool(argv):
    """Launch no-mistakes (`argv`) so nothing it writes can block it, and
    yield `(proc, read_output)`.

    Its stdout goes to an unnamed temporary file, which has no fixed capacity
    the way a pipe does, and its stderr to `DEVNULL`. `read_output()` waits for
    the tool's exit before it reads the file once from offset 0, as text
    decoded the way `Popen(text=True)` decodes: the locale encoding, strict
    errors, universal newlines. The file is closed on every exit, an interrupt
    included; the tool keeps the caller's process group and, on an interrupt,
    is never signalled, killed or waited for. Creating the file or launching
    the tool raises `OSError` to the caller (`drive_axi_run` reports it)."""
    with tempfile.TemporaryFile(mode="w+") as sink:
        proc = subprocess.Popen(argv, stdout=sink, stderr=subprocess.DEVNULL)

        def read_output():
            proc.wait()
            sink.seek(0)
            return sink.read()

        yield proc, read_output


# ── CR-CRU-224 §S2 — the shared stream relay ────────────────────────────────
#
# A runner that writes Crucible's event stream to a file (`CRUCIBLE_STREAM`)
# has it followed by `StreamRelay`, which sends what was written since the
# board's last acknowledgement to the open run, in throttled batches. The
# relay decodes and counts nothing: counting tests is the client's job.

#: The stream route of one open run.
RELAY_STREAM_PATH = "/api/v2/runs/{run_id}/stream"
#: The timeout of each stream post, and the bound on `finish`'s join.
RELAY_POST_TIMEOUT_SECONDS = 10.0
#: How many times `finish` tries one batch before it gives up on it.
RELAY_FINISH_ATTEMPTS = 3
#: A batch's body limit when health gives no `ingest_body_bytes`: its shipped
#: minimum, 1 MiB.
RELAY_DEFAULT_BATCH_BYTES = 1024 * 1024

_HTTP_STATUS = re.compile(r"^HTTP (\d{3})\b")
_JSON_QUOTES = len('""')


def _whole_utf8_length(data):
    """(PURE) How many leading bytes of `data` end at a complete UTF-8
    character: a trailing sequence whose lead byte announces more bytes than
    follow it is still being written, and is left out."""
    end = len(data)
    for back in range(1, min(4, end) + 1):
        byte = data[end - back]
        if byte & 0xC0 != 0x80:
            needed = (4 if byte >= 0xF0 else 3 if byte >= 0xE0
                      else 2 if byte >= 0xC0 else 1)
            return end - back if needed > back else end
    return end


def _fitting_text(text, body_bytes, limit):
    """(PURE) The longest prefix of `text` whose JSON-encoded string, added to
    a body of `body_bytes` with an empty `data`, stays within `limit`."""
    def size(count):
        return body_bytes + len(json.dumps(text[:count])) - _JSON_QUOTES
    if size(len(text)) <= limit:
        return text
    low, high = 0, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        if size(middle) <= limit:
            low = middle
        else:
            high = middle - 1
    return text[:low]


def _stream_answer(resp):
    """(PURE) What the board's answer to one stream post tells the relay:
    `("held", n)` for a 200, `("resend", n)` for a 409 carrying `held`,
    `("cut", error)` for a 413 carrying `held`, `("stop", error)` for any
    other client-class refusal, and `("retry", error)` for an unreachable
    board, a timeout, a 5xx or an answer that says nothing."""
    if not isinstance(resp, dict):
        return "retry", "the board gave no answer"
    held = resp.get("held")
    held = held if isinstance(held, int) and not isinstance(held, bool) else None
    if resp.get("ok"):
        return ("held", held) if held is not None else (
            "retry", "the board's answer carried no held")
    error = str(resp.get("error") or "the board refused the batch")
    status = _HTTP_STATUS.match(error)
    code = int(status.group(1)) if status else None
    if code is None or code >= 500:
        return "retry", error
    if code == 409 and held is not None:
        return "resend", held
    if code == 413 and held is not None:
        return "cut", error
    return "stop", error


class StreamRelay:
    """Follows the stream file at `path` and sends it, as written, to `POST
    /api/v2/runs/<runId>/stream` through `post_fn(path, payload, timeout=)`.

    `start()` runs a background thread that wakes every
    `SETTINGS.relay_seconds`, read at each wake, and
    sends what lies past `held`, the bytes the board has acknowledged, cut at
    the last complete UTF-8 character into batches whose encoded body stays
    within `batch_limit` (`RELAY_DEFAULT_BATCH_BYTES` when health gave none).
    The board's answer moves it on (`_stream_answer`): a 200's or a 409's
    `held` is the next `from`; a 413 carrying `held`, or any other client-class
    refusal, stops all further sending, said once on stderr; an unreachable
    board, a timeout or a 5xx is retried on the next tick, said once.

    `ticks`, when given, is a `StreamTicks` bracketed by the relay: started by
    `start()`, and finished first thing in `finish()`, so no in-run tick
    follows the runner's exit.

    `finish(deadline_seconds)` stops and joins the thread (bounded by the post
    timeout), sends what was never acknowledged with up to
    `RELAY_FINISH_ATTEMPTS` tries per batch before the deadline, confirms the
    board's `held` with an empty batch, and answers `(held, stopped)`:
    `stopped` is None, or the board's error naming why sending stopped."""

    def __init__(self, post_fn, project_key, agent_id, run_id, path, codec,
                 batch_limit, ticks=None):
        self._post_fn = post_fn
        self._ticks = ticks
        self._project_key = project_key
        self._agent_id = agent_id
        self._run_id = run_id
        self._route = RELAY_STREAM_PATH.format(
            run_id=urllib.parse.quote(str(run_id), safe=""))
        self._path = path
        self._codec = codec
        self._batch_limit = batch_limit or RELAY_DEFAULT_BATCH_BYTES
        self.held: int = 0
        self.stopped = None
        self._lock = threading.Lock()
        self._halt = threading.Event()
        self._thread = None
        self._said_retry = False
        self._said_unreadable = False

    def start(self):
        """Start the background thread that sends while the runner works."""
        if self._ticks is not None:
            self._ticks.start()
        self._thread = threading.Thread(target=self._follow, daemon=True,
                                        name=f"crucible-stream-relay-{self._run_id}")
        self._thread.start()

    def finish(self, deadline_seconds):
        """Stop the thread, send what the board has not acknowledged, confirm
        its `held`, and answer `(held, stopped)`."""
        ends = time.monotonic() + deadline_seconds
        if self._ticks is not None:
            self._ticks.finish(max(min(RELAY_POST_TIMEOUT_SECONDS,
                                       deadline_seconds), 0))
        self._halt.set()
        if self._thread is not None:
            self._thread.join(timeout=max(min(RELAY_POST_TIMEOUT_SECONDS,
                                              ends - time.monotonic()), 0))
        tries = 0
        while self.stopped is None and time.monotonic() < ends:
            batch = self._next_batch()
            if batch is None:
                break
            sent_from, data = batch
            kind = self._apply(sent_from, self._send(sent_from, data))
            tries = 0 if kind == "held" else tries + 1
            if tries >= RELAY_FINISH_ATTEMPTS:
                break
        if self.stopped is None and time.monotonic() < ends:
            self._apply(self.held, self._send(self.held, ""))
        return self.held, self.stopped

    def _follow(self):
        while not self._halt.wait(SETTINGS.relay_seconds):
            self._tick()

    def _tick(self):
        """Send every batch past `held`, until the file is sent, a retry waits
        for the next tick, or sending stopped."""
        while self.stopped is None and not self._halt.is_set():
            batch = self._next_batch()
            if batch is None:
                return
            sent_from, data = batch
            answer = self._send(sent_from, data)
            # An answer that lands once `finish` has set `_halt` is dropped:
            # `finish` sends from its own reading of `held` and confirms it.
            if self._halt.is_set():
                return
            if self._apply(sent_from, answer) not in ("held", "resend"):
                return

    def _send(self, sent_from, data):
        return self._post_fn(self._route, self._payload(sent_from, data),
                             timeout=RELAY_POST_TIMEOUT_SECONDS)

    def _payload(self, sent_from, data):
        return {"projectKey": self._project_key, "agentId": self._agent_id,
                "codec": self._codec, "from": sent_from, "data": data}

    def _next_batch(self):
        """`(from, data)`: the next batch past `held`, or None when nothing
        whole is left to send."""
        sent_from = self.held
        try:
            with open(self._path, "rb") as handle:
                handle.seek(sent_from)
                chunk = handle.read(self._batch_limit)
        except FileNotFoundError:
            return None
        except OSError as exc:
            if not self._said_unreadable:
                self._said_unreadable = True
                print(f"[crucible] WARN: the test stream {self._path} could "
                      f"not be read ({exc}) — it is tried again",
                      file=sys.stderr)
            return None
        text = chunk[:_whole_utf8_length(chunk)].decode("utf-8", "surrogateescape")
        empty = len(json.dumps(self._payload(sent_from, "")).encode())
        data = _fitting_text(text, empty, self._batch_limit)
        if not data:
            return None
        return sent_from, data

    def _apply(self, sent_from, resp):
        """Move the relay on by the board's answer to a batch sent at
        `sent_from`; answer the answer's kind."""
        kind, value = _stream_answer(resp)
        with self._lock:
            # A `held` or `resend` answer always carries an int `held`.
            if kind in ("held", "resend") and isinstance(value, int):
                if kind == "resend" and value == sent_from:
                    kind, value = "retry", resp.get("error")
                else:
                    self.held = value
            elif kind in ("cut", "stop"):
                self.stopped = value
        if kind in ("cut", "stop"):
            print(f"[crucible] WARN: the test stream to run {self._run_id} "
                  f"stopped: {value} — nothing more is sent", file=sys.stderr)
        elif kind == "retry" and not self._said_retry:
            self._said_retry = True
            print(f"[crucible] WARN: the test stream to run {self._run_id} "
                  f"could not be sent ({value}) — it is retried",
                  file=sys.stderr)
        return kind


# ── CR-CRU-225 §S2 — a streamed run's in-run count comes from its stream ────
#
# CR-CRU-201 §S4 step 6: no in-run `running N[/M]` tick while the relay lands
# batches (they keep the agent alive), and ticks whenever it does not. On a
# streamed run the count is the STREAM's `test-end`s, never the runner's
# console, so a runner whose console the client does not read still ticks.

#: The prefix of `RunNarrator`'s in-run ticks, which a landing relay stands in
#: for.
IN_RUN_TICK = "running "


class LandingPoster:
    """A relay's poster: posts through `post_fn(path, payload, timeout=)` and
    keeps `landing`, whether the board held the last batch it was sent, read
    as the relay reads it (`_stream_answer`): a held answer, or a resend that
    moves `from` on, lands; a refusal, a cut, a 5xx, an unreachable board or a
    resend from where the batch was sent does not. True until the first
    answer: the relay is taken as landing until the board says otherwise."""

    def __init__(self, post_fn):
        self._post_fn = post_fn
        self.landing = True

    def __call__(self, path, payload, timeout=None):
        resp = self._post_fn(path, payload, timeout=timeout)
        kind, held = _stream_answer(resp)
        self.landing = kind == "held" or (
            kind == "resend" and held != payload.get("from"))
        return resp

    def withhold_ticks(self, post):
        """`post(message)` that posts no in-run tick while the relay lands;
        every other message (the closing count, `ingesting…`) is posted."""
        def _post(message):
            if self.landing and message.startswith(IN_RUN_TICK):
                return None
            return post(message)
        return _post


class ConsoleTee:
    """The line observer `run_streamed` is handed on a relayed run: each line
    of the runner's combined output is written to the console file as read,
    then handed to the narrator. A write that fails is said once on stderr and
    ends the writing, never the run."""

    def __init__(self, handle, path, narrator):
        self._handle = handle
        self._path = path
        self._narrator = narrator

    def observe(self, line):
        """Write one line to the console file, then hand it to the narrator."""
        if self._handle is not None:
            try:
                self._handle.write(line)
                self._handle.flush()
            except OSError as exc:
                self._handle = None
                print(f"[crucible] WARN: the console {self._path} could not be "
                      f"written ({exc}) \u2014 the run continues", file=sys.stderr)
        if self._narrator is not None:
            self._narrator.observe(line)


@contextlib.contextmanager
def console_observer(relay, path, narrator):
    """The observer a run is handed: the narrator itself when nothing relays
    (`relay` None), otherwise a `ConsoleTee` writing the console file at
    `path` for the relay to follow. A console file that cannot be opened is
    said once on stderr, and the run goes on with the narrator alone."""
    with contextlib.ExitStack() as stack:
        handle = None
        if relay is not None:
            try:
                handle = stack.enter_context(
                    open(path, "w", encoding="utf-8", newline=""))
            except OSError as exc:
                print(f"[crucible] WARN: the console {path} could not be opened "
                      f"({exc}) \u2014 nothing of it is relayed", file=sys.stderr)
        yield narrator if handle is None else ConsoleTee(handle, path, narrator)


class StreamTicks:
    """Counts the stream file at `path` into `narrator`, a `RunNarrator`
    whose recogniser counts no console line and whose total is the
    `run-start`'s, when the stream states one. `post(message)` delivers each
    message; the relay's `LandingPoster.withhold_ticks` wraps it.

    `start()` runs a background thread that wakes every
    `SETTINGS.relay_seconds` (read at each wake), reads
    the whole lines written since its last reading, and moves the narrator on
    to the `test-end`s read so far (`RunNarrator.reach`). `finish(timeout)`
    stops it and joins it within `timeout`."""

    def __init__(self, post, path, codec=None, stated=None):
        self._path = path
        self._codec = codec or STREAM_RECORD_CODEC
        self._read_to = 0
        self._ends = 0
        self._stated = int(stated or 0)
        self._halt = threading.Event()
        self._thread = None
        self.narrator = RunNarrator(post, lambda _line: False,
                                    total=lambda: self._stated)

    def start(self):
        """Start the thread that counts while the runner works."""
        self._thread = threading.Thread(target=self._follow, daemon=True,
                                        name="crucible-stream-ticks")
        self._thread.start()

    def finish(self, timeout):
        """Stop the thread and join it within `timeout` seconds."""
        self._halt.set()
        if self._thread is not None:
            self._thread.join(timeout=timeout)

    def _follow(self):
        while not self._halt.wait(SETTINGS.relay_seconds):
            self._read()
            self.narrator.reach(self._ends)

    def _read(self):
        """Count the whole lines written past the last reading. A file not
        yet written holds nothing; an unreadable one is the relay's to say."""
        try:
            with open(self._path, "rb") as handle:
                handle.seek(self._read_to)
                chunk = handle.read()
        except OSError:
            return
        whole = chunk[:chunk.rfind(b"\n") + 1]
        self._read_to += len(whole)
        for line in whole.splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            kind, given = _counted_event(event, self._codec)
            if kind == "result":
                self._ends += 1
            elif kind == "start":
                self._stated = int(given or 0)


def start_stream_relay(post_fn, tick_post, project_key, agent_id, run_id,
                       path, codec, batch_limit, listed_total=None):
    """Start a streamed run's relay: answer `(relay, narrator)`, the started
    `StreamRelay` sending the stream at `path` through a `LandingPoster` over
    `post_fn`, and the narrator its `StreamTicks` drives, posting through
    `tick_post` (no in-run tick while the relay lands), counting the stream
    through `codec` against `listed_total` (the board's answer to the run's
    test list) when one is known. The narrator also says the close's
    messages (`close_streamed_run`)."""
    poster = LandingPoster(post_fn)
    ticks = StreamTicks(poster.withhold_ticks(tick_post), path, codec,
                        listed_total)
    relay = StreamRelay(poster, project_key, agent_id, run_id, path, codec,
                        batch_limit, ticks=ticks)
    relay.start()
    return relay, ticks.narrator


# ── the streamed-run close: what follows a streamed run's runner exit ───────
#
# A run whose record is its runner's event stream (`crucible-events`, relayed
# by `StreamRelay`) is decided, once the runner exits, by the stream file
# alone: zero discovery, ran nothing, no test written (the compile ingest), or
# the stream's close. Every client that streams a run ends it here, so the
# stream is read in this module only; a client contributes its envelope, its
# compile ingest and its runner's no-report and zero-discovery readings.

#: The record stream codec the shipped runners and reporters write.
STREAM_RECORD_CODEC = "crucible-events"
#: nextest's `libtest-json-plus` stream, the rust client's record.
NEXTEST_STREAM_CODEC = "nextest"
#: `go test -json`'s stream, the go client's record.
GO_TEST_STREAM_CODEC = "go-test"


def _counted_event(event, codec):
    """(PURE) What one decoded stream line counts as under `codec`, as
    `(kind, value)`: `("result", ran)` for one test's result (`ran` when it
    passed or failed), `("end", total)` for a `crucible-events` `run-end`
    (its int total, else None), `("start", total)` for a `run-start` stating
    an int total, `("started", name)` for a nextest test that began, and
    `(None, None)` for anything else. A go-test result counts for a
    top-level test only (no `/`), the granularity of `go test -list`."""
    if not isinstance(event, dict):
        return None, None
    if codec == GO_TEST_STREAM_CODEC:
        test, action = event.get("Test"), event.get("Action")
        if not isinstance(test, str) or "/" in test or action not in ("pass", "fail", "skip"):
            return None, None
        return "result", action != "skip"
    kind = event.get("event")
    if codec == NEXTEST_STREAM_CODEC:
        if event.get("type") != "test":
            return None, None
        if kind in ("ok", "failed", "ignored"):
            return "result", kind != "ignored"
        return ("started", event.get("name")) if kind == "started" else (None, None)
    given = event.get("total")
    given = given if isinstance(given, int) and not isinstance(given, bool) else None
    if kind == "test-end":
        return "result", event.get("status") in ("pass", "fail")
    if kind == "run-end":
        return "end", given
    if kind == "run-start" and given is not None:
        return "start", given
    return None, None


def stream_counts(path, codec=STREAM_RECORD_CODEC):
    """The one reading of a stream file through its `codec`: `(results,
    run_end_total, run_start_total, ran)`. For `crucible-events` a result is
    a `test-end`; `run_end_total` is None when the stream holds no `run-end`
    (a `run-end` stating no int total counts its `test-end`s so far), and
    `run_start_total` None when no `run-start` states an int total. For
    `nextest` a result is an `ok`, `failed` or `ignored` test line; the
    stream states no total, so its end total is its result count when no
    test began without a result, else None. `ran` counts the results that
    passed or failed. A missing file holds nothing; an unreadable one is
    said on stderr and holds nothing."""
    count, ran, total, stated = 0, 0, None, None
    unfinished = set()
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                kind, value = _counted_event(event, codec)
                if kind == "result":
                    count += 1
                    ran += bool(value)
                    unfinished.discard(event.get("name"))
                elif kind == "started":
                    unfinished.add(value)
                elif kind == "end":
                    total = count if value is None else value
                elif kind == "start":
                    stated = value
    except FileNotFoundError:
        return 0, None, None, 0
    except OSError as exc:
        print(f"[crucible] WARN: could not read the stream {path} ({exc}) — "
              f"it counts as holding no test", file=sys.stderr)
        return 0, None, None, 0
    if codec == NEXTEST_STREAM_CODEC and not unfinished:
        total = count
    return count, total, stated, ran


def _narrated_total(count, total, stated):
    """(PURE) The denominator of a streamed run's closing `ran N/M`: the
    `run-end`'s total, else the `run-start`'s never below the count, else
    the count."""
    if total is not None:
        return total
    return max(count, stated) if stated is not None else count


def emit_unfiled_run(verb, result, unfiled, warnings, *, artifact, emit,
                     no_report_warning, zero_discovery=None, stack=None,
                     gate=False):
    """The exit of a streamed run for which no run was opened (the board
    could not be reached or answered no runId, or the run lifecycle was opted
    out of): the suite ran and nothing was filed. ONE `ok: false` envelope
    names the cause `unfiled` as its `error`, carries `warnings`, and says
    what the runner did: a discovery that found nothing, or a runner that
    exited non-zero having written no test. Returns the exit code."""
    print(f"[crucible] ERROR: {unfiled}", file=sys.stderr)
    found = list(warnings)
    help_steps = [f"re-run {verb} --agent <agentId> once the board answers",
                  "status"]
    zero = zero_discovery(result) if zero_discovery is not None else None
    if zero is not None:
        warning, help_step = zero
        found.append(warning)
        help_steps = [help_step, *help_steps]
    elif result.returncode:
        found.append(no_report_warning(result))
        help_steps = _core.no_report_help(verb, artifact)
    if gate:
        found += _core.whole_suite_unreported_warnings(
            stack, {"ok": False, "error": unfiled})
    emit(False, {"error": unfiled, "help": help_steps}, found,
         f"{verb}: ok=False — {unfiled}")
    return result.returncode or 1


def close_streamed_run(verb, result, *, run_id, held, stream_path, stack,
                       framework, post_fn, project_key, agent_id, tier,
                       context, release, warnings, emit, emit_ingest,
                       ingest_compile, no_report_warning, zero_discovery=None,
                       collect_coverage=None, narrator=None, unfiled=None,
                       gate=False, codec=STREAM_RECORD_CODEC,
                       coverage_codec=None, base_url=None, close_warnings=(),
                       listed_total=None, ran_nothing_through_emit=False):
    """Close a streamed run once its runner exited and its relay finished:
    `result` is the runner's `CompletedProcess`, `held` the bytes of the
    stream the board confirmed, `stream_path` the stream file. Returns the
    verb's exit code.

    The client's own facts arrive as hooks: `emit(ok, fields, warnings,
    legacy_line)` writes its envelope (on the compile close also given
    `cycle_id=`, the cycle the board answered the compile record with),
    `emit_ingest(resp, help_steps, warnings, ok)` its filed run's envelope,
    `ingest_compile(result)` files the runner's output as a compile failure
    closing `run_id` and returns the board's answer (None for a runner whose
    compile failure is filed before it runs: its stream is then closed),
    `no_report_warning(result)` names a run that wrote no test, and
    `zero_discovery(result)` (None for a runner with no such reading) answers
    `(warning, help_step)` for an honest empty discovery, else None.

    With no `run_id` the run is unfiled (`emit_unfiled_run`, `unfiled` its
    cause). Otherwise the stream decides, in order: zero discovery (the run
    is aborted), ran nothing (`emit_ran_nothing`), and then, after the
    closing `ran N/M` and `ingesting…`, a failed runner that wrote no
    `test-end` and left the board nothing held is filed by the compile
    ingest; any other run is closed by its stream (`close_stream`, carrying
    `framework` and, when `collect_coverage` found any, the coverage under
    `coverage_codec`), with the no-report warning when no `test-end` was
    written. `close_warnings` join only a run closed by its stream; `gate`
    derives its help from the run state (`run_help`, at `base_url`) and adds
    the whole-suite-unreported warning. The stream is counted through
    `codec`; `listed_total`, the board's answer to the run's test list, is
    the closing narration's total when known. `ran_nothing_through_emit`
    hands the ran-nothing envelope to `emit` too, rather than writing it
    (a caller that states several runs in one envelope of its own)."""
    artifact = os.path.basename(stream_path)
    warnings = list(warnings)
    if run_id is None:
        return emit_unfiled_run(
            verb, result, unfiled or "the board opened no run", warnings,
            artifact=artifact, emit=emit, no_report_warning=no_report_warning,
            zero_discovery=zero_discovery, stack=stack, gate=gate)
    count, total, stated, _ran = stream_counts(stream_path, codec)
    # A hermetic run's tripwire hits are never lost: a run that caught one is
    # always filed, by its stream when the board holds one, else with its hits
    # alone (`file_leaked_run`), even when its runner reported nothing. Only
    # this run's own hits count.
    leaked = bool(_core.pending_hermetic_run_leaks())
    zero = (zero_discovery(result)
            if count == 0 and zero_discovery is not None and not leaked
            else None)
    if zero is not None:
        warning, help_step = zero
        emit(False, {"help": [help_step]},
             warnings + [warning] + no_report_left_open_warnings(
                 run_id, artifact, post_fn=post_fn, project_key=project_key,
                 agent_id=agent_id), None)
        return 1
    if not leaked and ran_nothing(result.returncode,
                                  count if total is not None else None):
        return emit_ran_nothing(
            verb, artifact, result.returncode, result.stdout or "", run_id,
            warnings, post_fn=post_fn, project_key=project_key,
            agent_id=agent_id,
            emit=emit if ran_nothing_through_emit else None)
    # A failed runner that wrote no `test-end` is the no-report failure, and
    # its envelope says so whichever close follows. The compile path needs
    # nothing of the stream held by the board too; a stream the board holds
    # (a `run-start` the runner wrote before it died) is closed as a stream.
    no_test_end = bool(result.returncode) and count == 0
    wrote_no_test = (no_test_end and held == 0 and ingest_compile is not None
                     and not leaked)
    coverage_paths = []
    if collect_coverage is not None and not wrote_no_test:
        coverage_paths, missing = collect_coverage()
        warnings += missing
    if narrator is not None:
        # The final count, then `ingesting…`, both ahead of the close.
        narrated = (_narrated_total(count, total, stated) if listed_total is None
                    else max(count, listed_total))
        narrator.say(f"ran {count}/{narrated}")
        narrator.say(INGESTING_MESSAGE)
    if wrote_no_test and ingest_compile is not None:
        # Its captured output is filed as a compile failure, closing the run,
        # and the envelope states the cycle the board answered it with.
        answer = ingest_compile(result)
        emit(False, {"help": _core.no_report_help(verb, artifact)},
             warnings + [no_report_warning(result)],
             f"{verb}: ok=False — no {artifact} test, ingested as compile",
             cycle_id=_core.echoed_cycle_id(answer))
        return result.returncode or 1
    if no_test_end:
        warnings.append(no_report_warning(result))
    runner_exit = runner_exit_code(result.returncode)
    if leaked and held == 0:
        # The board holds no stream to close, so the run is filed with its
        # hits alone.
        resp = file_leaked_run(
            post_fn, stack=stack, project_key=project_key, agent_id=agent_id,
            run_id=run_id, raw=result.stdout or None, runner_exit=runner_exit,
            tier=tier, context=context, release=release, framework=framework)
    else:
        resp = close_stream(
            post_fn, stack=stack, project_key=project_key, agent_id=agent_id,
            run_id=run_id, codec=codec, raw=result.stdout,
            coverage_codec=coverage_codec if coverage_paths else None,
            coverage_paths=coverage_paths, tier=tier, context=context,
            release=release, runner_exit=runner_exit, framework=framework)
    exit_code = verb_exit(runner_exit, resp)
    warnings += list(close_warnings)
    help_steps = None
    if gate:
        help_steps = _core.run_help(verb, exit_code == 0,
                                    filed_run(resp).get("failed"), base_url)
        warnings += _core.whole_suite_unreported_warnings(stack, resp)
    # A no-report run is a failure envelope whichever close filed it.
    emit_ingest(resp, help_steps, warnings, False if no_test_end else None)
    return exit_code


# ── the pytest path: its command, its output, its reports ───────────────────

#: The file name every JUnit report a run ingests matches.
JUNIT_REPORT_GLOB = "TEST-*.xml"

#: The one JUnit report pytest is told to write into the reports dir.
PYTEST_JUNIT_FILE = "TEST-pytest.xml"


def pytest_command(python, reports_dir, selection, *, pattern=None):
    """The pytest invocation: `python` running pytest verbosely, writing one
    JUnit report into `reports_dir` in the xunit1 family (the one that stamps
    `file=` on each test case) with its suite name pinned to `pytest`, then
    `-o python_files=<pattern>` when a pattern is given, then every item of
    `selection` (node ids, or a start dir). An empty selection and no pattern
    leave discovery to the project's own pytest configuration."""
    argv = [python, "-m", "pytest", "-v",
            "-o", "junit_family=xunit1", "-o", "junit_suite_name=pytest",
            f"--junitxml={os.path.join(reports_dir, PYTEST_JUNIT_FILE)}"]
    if pattern:
        argv += ["-o", f"python_files={pattern}"]
    return argv + list(selection)


# pytest's `-v` lines: the line ending collection (`collected N items`, maybe
# `/ D deselected / S selected`, maybe after `collecting ... `), and one verdict
# line per finished test (`<nodeid> PASSED [ 33%]`). A subtest's `SUB...`
# verdict and the short summary's `FAILED <nodeid> - ...` are no finished test.
_PYTEST_COLLECTED_LINE = re.compile(
    r"^(?:collecting \.\.\. )?collected (\d+) items?\b(.*)$")
_PYTEST_SELECTED = re.compile(r"/ (\d+) selected\b")
_PYTEST_VERDICT_LINE = re.compile(
    r"^\S+::\S+.*\s(?:PASSED|FAILED|SKIPPED|ERROR|XFAIL|XPASS)(?:\s|$)")


class PytestProgress:
    """pytest's half of the shared narration: reads the selected total from
    the line ending collection and counts one completion per verdict line."""

    def __init__(self):
        self.selected = 0

    def recognise(self, line):
        """True when `line` is one finished test; records the selected total."""
        text = line.rstrip("\r\n")
        collected = _PYTEST_COLLECTED_LINE.match(text)
        if collected:
            stated = _PYTEST_SELECTED.search(collected.group(2))
            self.selected = int(stated.group(1) if stated else collected.group(1))
            return False
        return _PYTEST_VERDICT_LINE.match(text) is not None


# pytest's report of a passing subtest: a `SUBPASSED` verdict line, or the
# closing summary's `N subtests passed`.
_PYTEST_SUBTESTS_PASSED = re.compile(r"\sSUBPASSED\b|\b[1-9]\d* subtests? passed\b")

#: The detail of the warning that passing subtests went uncounted.
PYTEST_SUBTESTS_UNCOUNTED_DETAIL = (
    "pytest writes no test case for a passing subtest in its JUnit report, "
    "so passing subtests were not counted")


def pytest_reports_passing_subtest(line):
    """Whether `line` is pytest reporting a passing subtest: a `SUBPASSED`
    verdict line, or a summary of one or more passed subtests."""
    return _PYTEST_SUBTESTS_PASSED.search(line) is not None


class PytestSubtestWatch:
    """Watches a pytest run's output for a passing subtest, which pytest's
    JUnit report leaves uncounted, passing every line on to the run's
    narrator (if any). What it saw rides every envelope the run produces as
    one `subtests-uncounted` warning."""

    def __init__(self, narrator=None):
        self._narrator = narrator
        self._watching = True

    def observe(self, line):
        """Feed one line of pytest's output."""
        if self._watching and pytest_reports_passing_subtest(line):
            self._watching = False
        if self._narrator is not None:
            self._narrator.observe(line)

    def warnings(self):
        """`[{code: subtests-uncounted, detail}]` once a passing subtest was
        seen, else `[]`."""
        if self._watching:
            return []
        return [{"code": "subtests-uncounted",
                 "detail": PYTEST_SUBTESTS_UNCOUNTED_DETAIL}]


#: pytest's exit codes for a run it could not carry out as a runner: an
#: internal error (3) and a usage error (4: a node id it cannot find, a
#: conftest it cannot load). Whatever JUnit it wrote then is no test result.
PYTEST_RUNNER_FAILURES = (3, 4)

# pytest's own report of why it failed as a runner (under `-v` it may follow
# the `collecting ... ` it printed on the same line).
_PYTEST_ERROR_LINE = re.compile(
    r"^(?:collecting \.\.\. )?"
    r"(?P<error>(?:ERROR:|INTERNALERROR|ImportError while loading conftest).*)")


def pytest_failed_as_runner(returncode):
    """Whether a pytest exit code says pytest failed as a runner, not with a
    result."""
    return returncode in PYTEST_RUNNER_FAILURES


def pytest_error_line(output):
    """pytest's own error line in its captured output (the last one), or
    None when it printed none."""
    found = [m.group("error").strip()
             for m in map(_PYTEST_ERROR_LINE.match, (output or "").splitlines())
             if m]
    return found[-1] if found else None


#: How long the pytest import probe may take before it is given up on.
PYTEST_PROBE_TIMEOUT_S = 60


def pytest_probe_timeout():
    """How many seconds the pytest import probe waits for an answer before it
    gives up: the timeout `pytest_importable` uses when called now."""
    return PYTEST_PROBE_TIMEOUT_S


def pytest_importable(python, cwd, env=None):
    """Whether `python` can import pytest, probed in `cwd`: True when it
    imports, False when it cannot or the interpreter cannot be started, and
    None when the probe does not answer within `PYTEST_PROBE_TIMEOUT_S`.

    With `env` (even an empty one) the probe's child runs in exactly that
    environment; without it the child inherits this process's."""
    try:
        probe = subprocess.run([python, "-c", "import pytest"],
                               cwd=cwd, env=env, capture_output=True, text=True,
                               check=False, timeout=PYTEST_PROBE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        return None
    except OSError:
        return False
    return probe.returncode == 0


def junit_report_paths(reports_dir):
    """Every JUnit report in `reports_dir`, in sorted path order; none for a
    missing directory."""
    return sorted(glob.glob(os.path.join(reports_dir, JUNIT_REPORT_GLOB)))


def _is_junit_report(entry):
    """Whether the directory entry `entry` is named as a JUnit report."""
    return fnmatch.fnmatchcase(entry, JUNIT_REPORT_GLOB)


def produced_junit(reports_dir):
    """Whether `reports_dir` exists and holds at least one JUnit report."""
    return os.path.isdir(reports_dir) and any(
        _is_junit_report(e) for e in os.listdir(reports_dir))


# ── a handed-on folder of reports: `auto-ingest` ────────────────────────────

#: The verb that files a folder of JUnit reports another tool wrote.
AUTO_INGEST_VERB = "auto-ingest"

#: The names of the JUnit reports a folder handed on to `auto-ingest` is
#: filed from: bun's one report and the surefire form, alike.
HANDED_ON_REPORT_NAMES = ("junit.xml", JUNIT_REPORT_GLOB)

#: `auto-ingest --agent`'s help, the same on every client.
AUTO_INGEST_AGENT_HELP = (
    "Agent id the run is filed under \u2014 REQUIRED. No registration is "
    "needed: an agent whose session was started is enough.")


def auto_ingest_reports_help(default):
    """`auto-ingest --reports`'s help: the folder is filed as one run from
    its `junit.xml` and every `TEST-*.xml`, with no tool of the stack, and is
    left as it was; `default` says what the client does without it."""
    return ("The folder of JUnit reports to file as ONE run of the agent: its "
            "junit.xml and every TEST-*.xml. No tool of the stack is run, no "
            "registration is needed, and the reports are left as they are. "
            "Exits 0 once the run is filed, whatever its tests' results. "
            f"Without --reports: {default}")


def add_auto_ingest_reports_arg(p, default):
    """Declare `auto-ingest --reports` on `p`, its help naming `default`."""
    p.add_argument("--reports", help=auto_ingest_reports_help(default))


def _handed_on_help():
    """The help of a refused folder handed on: the call again, whole."""
    return [f"re-run {AUTO_INGEST_VERB} --agent <agentId> --reports <folder>",
            "status"]


def handed_on_report_paths(reports_dir, names=HANDED_ON_REPORT_NAMES):
    """Every file of `reports_dir` whose name matches one of `names`, in
    sorted path order; none for a missing folder."""
    if not os.path.isdir(reports_dir):
        return []
    return sorted(
        os.path.join(reports_dir, entry) for entry in os.listdir(reports_dir)
        if any(fnmatch.fnmatchcase(entry, name) for name in names)
        and os.path.isfile(os.path.join(reports_dir, entry)))


#: The root elements a JUnit report is written under: bun's `<testsuites>`
#: and the surefire form's one `<testsuite>`.
JUNIT_REPORT_ROOTS = ("testsuites", "testsuite")

# The check below follows the board's own JUnit reader, `parseXml` and
# `parseJunit` in src/codecs/junit.ts, step for step: who changes one changes
# the other. It refuses exactly what that reader throws on, and lets pass all
# it lets pass (any character, an entity it does not know, a DTD, a default
# namespace). It expands no entity and fetches nothing.

#: The whitespace of JavaScript's `\s` and `trim()`, as the board reads it.
_JS_SPACE = ("\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005"
             "\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")
_S = re.escape(_JS_SPACE)
_TAG_NAME = re.compile(f"[^{_S}/>]+")
_ATTRIBUTE = re.compile(f"([^{_S}=/>]+)[{_S}]*=[{_S}]*(\"([^\"]*)\"|'([^']*)')")
_ENTITY = re.compile(r"&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);")
#: The markup the board's reader steps over: its opening, its end, its name.
_SKIPPED_MARKUP = (("<!--", "-->", "comment"),
                   ("<![CDATA[", "]]>", "CDATA section"),
                   ("<?", "?>", "processing instruction"),
                   ("<!", ">", "declaration"))


def _no_character(text, start=0, end=None):
    """The first character reference of `text[start:end]` past U+10FFFF,
    which the board's `decodeEntities` throws on, or `None`."""
    for match in _ENTITY.finditer(text, start, len(text) if end is None else end):
        body = match.group(1)
        if body.startswith("#"):
            code = int(body[2:], 16) if body.startswith("#x") else int(body[1:])
            if code > 0x10FFFF:
                return match.group(0)
    return None


def _board_reading_fault(text):
    """Why the board's JUnit reader would skip the report `text`, as
    `("cut" | "malformed" | "no-element" | "root", detail)`, or `None`."""
    stack, root, i = [], None, 0
    while i < len(text):
        if text[i] != "<":
            end = text.find("<", i)
            end = len(text) if end == -1 else end
            if (ref := _no_character(text, i, end)) is not None:
                return "malformed", f"{ref} names no character"
            i = end
            continue
        skipped = next((m for m in _SKIPPED_MARKUP if text.startswith(m[0], i)), None)
        if skipped is not None:
            opener, closer, what = skipped
            end = text.find(closer, i + len(opener))
            if end == -1:
                return "cut", f"unterminated {what}"
            i = end + len(closer)
        elif text.startswith("</", i):
            end = text.find(">", i + 2)
            if end == -1:
                return "cut", "unterminated closing tag"
            name = text[i + 2:end].strip(_JS_SPACE)
            if not stack or stack.pop() != name:
                return "malformed", f"unexpected closing tag </{name}>"
            i = end + 1
        else:
            end = text.find(">", i + 1)
            if end == -1:
                return "cut", "unterminated opening tag"
            inner = text[i + 1:end]
            self_closing = inner.endswith("/")
            if self_closing:
                inner = inner[:-1]
            name = _TAG_NAME.match(inner.strip(_JS_SPACE))
            if name is None:
                return "malformed", "empty tag name"
            for attribute in _ATTRIBUTE.finditer(inner[len(name.group(0)):]):
                value = attribute.group(3) if attribute.group(3) is not None else attribute.group(4)
                if (ref := _no_character(value)) is not None:
                    return "malformed", f"{ref} names no character"
            if not stack and root is None:
                root = name.group(0)
            if not self_closing:
                stack.append(name.group(0))
            i = end + 1
    if stack:
        return "cut", f"unclosed tag <{stack[-1]}>"
    if root is None:
        return "no-element", "no root element"
    if root not in JUNIT_REPORT_ROOTS:
        return "root", root
    return None


def unreadable_report_reason(path):
    """What is wrong with the report at `path`, or `None` when the board's
    JUnit reader takes it: read as it is sent, UTF-8 text with a byte that
    is no UTF-8 replaced, and judged as `_board_reading_fault` judges it."""
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            fault = _board_reading_fault(handle.read())
    except OSError as exc:
        return f"it could not be opened ({exc.strerror or type(exc).__name__})"
    if fault is None:
        return None
    kind, detail = fault
    if kind == "root":
        return (f"it is XML but no JUnit report: its root is <{detail}>, "
                f"not <testsuites> or <testsuite>")
    return {"cut": f"it is cut short ({detail})",
            "no-element": "it is not XML: it holds no element",
            "malformed": f"it is not well-formed XML ({detail})"}[kind]


def unreadable_reports_refusal(paths):
    """The refusal naming each report of `paths` that is no whole JUnit
    report and what is wrong with it, or `None` when every one is whole."""
    faults = [(path, unreadable_report_reason(path)) for path in paths]
    named = [f"{path} can't be read: {reason}" for path, reason in faults if reason]
    return f"{'; '.join(named)}; nothing was filed" if named else None


def auto_ingest(reports_dir, *, get_fn, project_key, agent_id, cycle_id,
                run_context, file_reports, emit, emit_run,
                names=HANDED_ON_REPORT_NAMES, failed_exits=False,
                handed_on=True):
    """File the JUnit reports of `reports_dir` (each file `names` matches)
    as ONE run of `agent_id`, under `cycle_id` when given. Nothing is run and
    nothing in the folder is moved or written to.

    A folder that is missing or holds no report is refused before the board
    is asked anything: `emit(ok, fields, warnings, line)` gives the refusal's
    envelope, its `error` the reason, and the verb exits 1. A folder
    `handed_on` (`--reports`) is refused in words of the folder alone, since
    no runner ran; a client's usual folder keeps its runner's words. A folder
    handed on is taken whole or not at all: every report is read first, and
    when one is no whole JUnit report nothing is sent, the verb exits 1 and
    its `error` names that report and what is wrong with it. Otherwise the
    attribution pre-flight is read, `file_reports(paths, context)` makes the
    one ingest and `emit_run(resp, warnings)` gives its envelope. The exit is
    0 when the board filed the run, 1 when it did not; `failed_exits` makes
    a filed run that holds a failed test exit 1 too."""
    artifact = " or ".join(names)
    paths = handed_on_report_paths(reports_dir, names)
    if not paths:
        reason = (f"no {artifact} in {reports_dir}" if os.path.isdir(reports_dir)
                  else f"the reports folder {reports_dir} does not exist")
        print(f"[crucible] {reason} \u2014 nothing to ingest", file=sys.stderr)
        error = f"{reason}; nothing was filed"
        if handed_on:
            fields = {"error": error, "help": _handed_on_help()}
            warning = {"code": "no-test-reports", "detail": error}
        else:
            fields = {"error": error,
                      "help": _core.no_report_help(AUTO_INGEST_VERB, artifact)}
            warning = _core.no_report_warning(AUTO_INGEST_VERB, artifact, 1, "")
        emit(False, fields, [warning],
             f"{AUTO_INGEST_VERB}: ok=False \u2014 {reason}")
        return 1
    refusal = unreadable_reports_refusal(paths) if handed_on else None
    if refusal is not None:
        print(f"[crucible] {refusal}", file=sys.stderr)
        emit(False, {"error": refusal, "help": _handed_on_help()}, [],
             f"{AUTO_INGEST_VERB}: ok=False \u2014 {refusal}")
        return 1
    context = _core.cycle_context(run_context, cycle_id)
    warnings = _core.preflight_cycle_warnings(
        get_fn, project_key, agent_id, cycle_id=cycle_id, context=context,
        runs_runner=False)
    resp = file_reports(paths, context or None)
    emit_run(resp, warnings)
    failed = failed_exits and _core.filed_run(resp).get("failed")
    return 0 if resp.get("ok") and not failed else 1


#: The outcomes of a finished pytest run (`pytest_run_outcome`): its JUnit is
#: filed, it ran nothing, or it left no result to file.
PYTEST_OUTCOME_FILE = "file"
PYTEST_OUTCOME_RAN_NOTHING = "ran-nothing"
PYTEST_OUTCOME_NO_RESULT = "no-result"


def pytest_run_outcome(returncode, reports_dir):
    """What a client does with a finished pytest run, read from its exit and
    the JUnit reports in `reports_dir`; each client files it its own way.

    `PYTEST_OUTCOME_NO_RESULT` when pytest failed as a runner (whatever JUnit
    it left) or left no JUnit report; `PYTEST_OUTCOME_RAN_NOTHING` when its
    report holds no test case, `ran_nothing` says so and no hermetic leak is
    pending; otherwise `PYTEST_OUTCOME_FILE`. A pending leak is only read
    here, never taken: the filing that carries it takes it."""
    if pytest_failed_as_runner(returncode) or not produced_junit(reports_dir):
        return PYTEST_OUTCOME_NO_RESULT
    if (not _core.pending_hermetic_run_leaks()
            and ran_nothing(returncode,
                            junit_testcase_count(junit_report_paths(reports_dir)))):
        return PYTEST_OUTCOME_RAN_NOTHING
    return PYTEST_OUTCOME_FILE


def wipe_junit_reports(reports_dir):
    """Remove the stale JUnit reports in `reports_dir` a run is about to
    rewrite, and nothing else; a missing directory is left alone."""
    if os.path.isdir(reports_dir):
        for entry in os.listdir(reports_dir):
            if _is_junit_report(entry):
                with contextlib.suppress(OSError):
                    os.remove(os.path.join(reports_dir, entry))


#: The fallback text when pytest wrote no JUnit report and printed nothing.
PYTEST_NO_REPORT_TEXT = ("pytest produced no JUnit XML "
                         "(collection/usage failure, no output captured)")


def pytest_no_report_subject(verb):
    """What a no-report detail says produced no report under pytest."""
    return f"{verb} under pytest"
