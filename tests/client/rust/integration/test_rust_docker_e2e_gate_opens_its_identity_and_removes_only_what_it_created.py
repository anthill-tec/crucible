"""rust's `docker-e2e-gate` opens its run's identity and removes only what it
created, as `smoke-test` does.

The gate shares the smoke body (`_smoke_run`) with `smoke-test`, and after its
refusals it enters the same gated-run bracket:

  - a fresh agent (its heartbeat answered `changed: true`): the identity's
    heartbeat comes before the run's `runs/start`, and the agent is removed,
    silently, exactly once, after the run's last ingest;
  - the run's narration heartbeats are observed by that identity: a tick
    answered `changed: true` makes the row the run's to remove, even when the
    opening heartbeat found it already there;
  - `--cycle` is the binding the opening heartbeat carries;
  - a registered agent (every heartbeat answered `changed: false`) is kept:
    no removal is posted, and the close says the row was the caller's;
  - a run refused before it starts (an unsupported nextest) posts nothing:
    no heartbeat, no removal and no run.

Each test drives the real rust client as a subprocess on the shared fake
`cargo` and `docker` (`tests/client/rust_stream_harness.py`) against a
`RecordingBoard`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.rust.integration.test_rust_docker_e2e_gate_opens_its_identity_and_removes_only_what_it_created
"""

import unittest

from tests.client.client_cadence_settings import SHORT_RELAY
from tests.client.rust_stream_harness import (
    AGENT,
    COMPILE,
    PROJECT_KEY,
    RUNS,
    START,
    StreamedRustProject,
    diagnostics,
    envelope,
)

VERB = "docker-e2e-gate"
HEARTBEAT = "/api/v2/agents/heartbeat"
UNREGISTER = "/api/v2/agents/unregister"
INGESTS = (RUNS, "/api/v2/runs/parsed", COMPILE)
#: The cycle a bound drive passes as `--cycle`.
CYCLE = 4243
#: Each drive's bound: the fake docker and cargo answer at once.
TIMEOUT = 60
#: The board's answer to a heartbeat for an agent row that already existed.
ALREADY_THERE = {"ok": True, "changed": False}


def _indices(posts, path):
    return [i for i, (p, _b) in enumerate(posts) if p == path]


def _removals(posts):
    """`[(wire index, (agentId, projectKey, silent))]` of every removal."""
    return [(i, (b.get("agentId"), b.get("projectKey"), b.get("silent")))
            for i, (p, b) in enumerate(posts)
            if p == UNREGISTER and isinstance(b, dict)]


class DockerE2eGateOpensItsIdentityTest(unittest.TestCase):
    maxDiff = 4000

    def project(self):
        return StreamedRustProject(self, settings=SHORT_RELAY, timeout=TIMEOUT)

    def drive(self, p, *extra, **fake):
        return p.drive(VERB, *extra, FAKE_TOTAL="2", **fake)

    def assert_one_filed_run(self, p, result):
        """Non-vacuity: the gate ran, opened one run and closed it."""
        where = diagnostics(result)
        self.assertEqual(result.returncode, 0, f"the gate passes; {where}")
        self.assertEqual(len(p.starts()), 1, f"the gate opens exactly one run; {where}")
        self.assertEqual(len(p.closes()), 1, f"the gate closes its run once; {where}")

    def opening_heartbeats(self, posts):
        """The heartbeats posted before the run's `runs/start`."""
        starts = _indices(posts, START)
        if not starts:
            self.fail(f"the gate never opened a run; posts={posts!r}")
        return [b for i, (path, b) in enumerate(posts)
                if path == HEARTBEAT and i < starts[0]]

    def test_a_fresh_agents_gate_opens_its_identity_before_its_run_starts(self):
        p = self.project()
        result = self.drive(p)
        self.assert_one_filed_run(p, result)
        opening = self.opening_heartbeats(p.posts())
        self.assertEqual(
            [(b.get("agentId"), b.get("projectKey")) for b in opening],
            [(AGENT, PROJECT_KEY)],
            f"exactly one heartbeat, the gate's own identity, precedes its "
            f"runs/start; posts={p.posts()!r}; {diagnostics(result)}")
        self.assertNotIn("cycleId", opening[0],
                         "a gate given no --cycle binds its identity to none")

    def test_a_fresh_agents_gate_removes_the_agent_once_after_its_last_ingest(self):
        p = self.project()
        result = self.drive(p)
        self.assert_one_filed_run(p, result)
        posts = p.posts()
        removals = _removals(posts)
        self.assertEqual(
            [r for _i, r in removals], [(AGENT, PROJECT_KEY, True)],
            f"the agent its own heartbeat created is removed, silently, exactly "
            f"once; posts={posts!r}; {diagnostics(result)}")
        ingests = [i for i, (path, _b) in enumerate(posts) if path in INGESTS]
        self.assertEqual(len(ingests), 1, f"one ingest closes the run; posts={posts!r}")
        self.assertGreater(removals[0][0], ingests[-1],
                           f"the removal follows the run's last ingest; posts={posts!r}")
        self.assertIn(f"cleanup: ok=True agent={AGENT}", result.stderr,
                      "the close says the removal it made")

    def test_a_narration_heartbeat_that_created_the_agent_row_makes_it_the_runs_to_remove(self):
        """The opening heartbeat finds the row there (`changed: false`); a
        narration heartbeat after the run starts is answered `changed: true`
        (it re-created a pruned row). The identity observes that tick, so the
        row is the run's to remove."""
        p = self.project()
        p.board.answer("POST", HEARTBEAT, ALREADY_THERE, times=1)
        result = self.drive(p)
        self.assert_one_filed_run(p, result)
        posts = p.posts()
        start_at = _indices(posts, START)[0]
        narration = [i for i in _indices(posts, HEARTBEAT) if i > start_at]
        self.assertTrue(narration, f"the run narrates after it starts; posts={posts!r}")
        removals = _removals(posts)
        self.assertEqual(
            [r for _i, r in removals], [(AGENT, PROJECT_KEY, True)],
            f"the identity observed a narration heartbeat's `changed: true`, so "
            f"the run removes the row, silently, once; posts={posts!r}; "
            f"{diagnostics(result)}")
        self.assertEqual(
            len(self.opening_heartbeats(posts)), 1,
            f"the heartbeat answered `changed: false` is the identity's opening "
            f"one, before runs/start; posts={posts!r}")
        self.assertGreater(removals[0][0], narration[-1],
                           f"the removal follows the run's narration; posts={posts!r}")

    def test_the_gates_cycle_is_the_binding_its_opening_heartbeat_carries(self):
        p = self.project()
        result = self.drive(p, "--cycle", str(CYCLE))
        self.assert_one_filed_run(p, result)
        opening = self.opening_heartbeats(p.posts())
        self.assertEqual(
            [(b.get("agentId"), b.get("cycleId")) for b in opening],
            [(AGENT, CYCLE)],
            f"the identity's one opening heartbeat binds it to --cycle {CYCLE}; "
            f"posts={p.posts()!r}; {diagnostics(result)}")

    def test_a_registered_agents_gate_removes_no_agent_and_says_the_row_was_the_callers(self):
        p = self.project()
        p.board.answer("POST", HEARTBEAT, ALREADY_THERE)
        result = self.drive(p)
        self.assert_one_filed_run(p, result)
        posts = p.posts()
        self.assertTrue(_indices(posts, HEARTBEAT),
                        f"the gate's heartbeats reached the board; posts={posts!r}")
        self.assertEqual(_removals(posts), [],
                         f"a registered agent's row is the caller's: no removal is "
                         f"posted; posts={posts!r}; {diagnostics(result)}")
        self.assertIn(f"cleanup: skipped agent={AGENT}", result.stderr,
                      f"the close says the row pre-existed the run; {diagnostics(result)}")
        self.assertNotIn(f"cleanup: ok=True agent={AGENT}", result.stderr,
                         "the close never reports a removal it did not make")

    def test_a_gate_refused_for_an_unsupported_nextest_posts_no_heartbeat_removal_or_run(self):
        p = self.project()
        result = self.drive(p, FAKE_NEXTEST_VERSION="0.9.129")
        where = diagnostics(result)
        self.assertNotEqual(result.returncode, 0, f"the gate is refused; {where}")
        axi = envelope(result.stdout) or {}
        self.assertIs(axi.get("ok"), False, f"one refusal envelope; {where}")
        self.assertIn("0.9.129", str(axi), f"the refusal names the version found; {where}")
        self.assertEqual(p.posts(), [],
                         f"a gate refused before it runs posts no heartbeat, no "
                         f"removal and no run; posts={p.posts()!r}; {where}")


if __name__ == "__main__":
    unittest.main()
