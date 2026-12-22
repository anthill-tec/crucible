"""A CR's goal, repairs and criteria are declared, withdrawn and closed
through the clients, and a real board reads every one of them back.

The feature: a CR's declared facts travel from the clients' flags to the
board and back. No fake can prove it: that the body `cr-plan` sends is the
one the board's plan route takes, field for field, that a withdrawal sent as
null withdraws, that a VERIFY session's count and a close's late spec edits
land on the CR, and that `queue --fields` reads what the board derived
(`correctedBy` among it), is the board's own parsing, storage and
derivation, which a scripted board would only answer as the test told it to.

One CR goes through the whole of it, each step through a different client,
so that every client is covered:

  1. python declares its goal, the two CRs it corrects (one the board does
     not hold, which comes back as a warning) and its criteria;
  2. arduino reads them, and the corrected CR it holds reads the CR as its
     corrector;
  3. rust withdraws the goal, and bun reads it gone, the rest kept;
  4. mvn ends a VERIFY session bound to the CR's cycle with its count;
  5. go closes the CR with its late spec edits;
  6. eda reads all of it back, and the closed plan holds the count.

A second CR, already filed, is declared on by its name alone through python
(no release, wave or title given), and go reads the declarations back with
its release, wave, title and points as they were held.

The board is `tests/client/real_board.py`'s (`bun run src/server.ts` over a
temp store on a free port), booted once for the module; each client runs as a
subprocess from a scratch copy of the fleet that declares that board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_a_crs_declarations_and_close_out_facts_read_back_from_a_real_board
"""

import json
import shutil
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from tests.client.cr_declarations_drive_helpers import DECLARED_FACT_FIELDS, ids_in
from tests.client.project_create_harness import ScratchFleet
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import drive, why

ORCHESTRATOR = "facts-e2e-orchestrator"
VERIFIER = "facts-e2e-verify"
RELEASE = "9.1.0"
NEW = "FACTS-E2E-NEW"
OLD = "FACTS-E2E-OLD"
GHOST = "FACTS-E2E-GHOST"
GOAL = "G-faster-feedback"
COMMIT = "feedc0de0325e2e"
NAMED = "FACTS-E2E-NAMED"


def _request(base, method, path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    request = urllib.request.Request(  # noqa: S310 -- a loopback scratch board
        base + path, data=data, method=method,
        headers={"content-type": "application/json", "accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:  # noqa: S310
            return response.status, json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode())


class ACrsDeclarationsAndCloseOutFactsReadBackTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "declared-facts-e2e")
        try:
            cls.fleet = ScratchFleet(cls.board.base)
            cls._seed()
        except BaseException:
            if hasattr(cls, "fleet"):
                cls.fleet.close()
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.fleet.close()
        cls.board.close()

    @classmethod
    def _fixture(cls, method, path, payload, what):
        status, answer = _request(cls.board.base, method, path, payload)
        if not answer.get("ok"):
            raise RuntimeError(f"fixture: {what} refused {status} {answer!r}")
        return answer

    @classmethod
    def _seed(cls):
        """A registered orchestrator, a live proposal for the release, and the
        corrected CR planned in it."""
        key = cls.board.key
        cls._fixture("POST", "/api/v2/agents/register", {
            "projectKey": key, "agentId": ORCHESTRATOR, "role": "ORCHESTRATOR"},
            "orchestrator register")
        cls._fixture("POST", f"/api/v2/projects/{key}/release-proposals", {
            "label": RELEASE, "agentId": ORCHESTRATOR, "targetAt": 1830297600},
            "release proposal")
        cls._fixture("POST", f"/api/v2/projects/{key}/queue/plan", {
            "cr": OLD, "release": RELEASE, "wave": "1", "title": "the corrected cr",
            "agentId": ORCHESTRATOR}, "plan of the corrected cr")

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="declared-facts-e2e-project-"))
        self.addCleanup(shutil.rmtree, self.root, True)
        (self.root / ".env").write_text(
            f"CRUCIBLE_PROJECT_KEY={self.board.key}\n"
            f"CRUCIBLE_PROJECT_NAME={self.board.name}\n", encoding="utf-8")
        (self.root / "crucible.toml").write_text(
            f'[client]\nurl = "{self.board.base}"\n', encoding="utf-8")

    def run_verb(self, client, verb, *argv):
        result, axi = drive(self.fleet.script(client), verb, self.root, *argv)
        context = f"{client} {verb}: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, context)
        self.assertIs(axi.get("ok"), True, context)
        return axi, context

    def queue_rows(self, client, fields):
        axi, context = self.run_verb(client, "queue", "--fields", ",".join(fields))
        return {row.get("cr"): row for row in axi.get("queue") or []}, context

    def plan_cycle_done(self):
        """File the CR's plan with one cycle and make it active; answer the
        plan and cycle ids."""
        key = self.board.key
        filed = self._fixture("POST", f"/api/v2/projects/{key}/plans", {
            "agentId": ORCHESTRATOR, "cr": NEW, "cycles": [{"label": "verify"}]},
            "plan file")
        cycle_id = filed["cycles"][0]["id"]
        self._fixture(
            "PATCH", f"/api/v2/projects/{key}/plans/{filed['planId']}/cycles/{cycle_id}",
            {"agentId": ORCHESTRATOR, "status": "active"}, "cycle activation")
        return filed["planId"], cycle_id

    def test_a_crs_declarations_and_close_out_facts_read_back_through_every_client(self):
        key = self.board.key

        # 1. python declares all three.
        axi, context = self.run_verb(
            "python", "cr-plan", "--cr", NEW, "--release", RELEASE, "--wave", "1",
            "--title", "the declaring cr", "--goal", GOAL,
            "--corrects", f"{OLD},{GHOST}", "--acs", "4", "--agent", ORCHESTRATOR)
        entry = axi.get("entry") or {}
        self.assertEqual(entry.get("goal"), GOAL, context)
        self.assertEqual(sorted(entry.get("corrects") or []), sorted([OLD, GHOST]), context)
        self.assertEqual(entry.get("acs"), 4, context)
        warned = [w for w in axi.get("warnings") or [] if GHOST in json.dumps(w)]
        self.assertEqual(len(warned), 1, f"the unheld corrected CR is warned of; {context}")
        self.assertFalse([w for w in axi.get("warnings") or [] if OLD in json.dumps(w)],
                         f"the held corrected CR is not; {context}")

        # 2. arduino reads them back.
        rows, context = self.queue_rows("arduino", ("goal", "corrects", "correctedBy", "acs"))
        self.assertEqual(rows[NEW].get("goal"), GOAL, context)
        self.assertEqual(sorted(ids_in(rows[NEW].get("corrects"))), sorted([OLD, GHOST]),
                         context)
        self.assertEqual(rows[NEW].get("acs"), 4, context)
        self.assertEqual(ids_in(rows[OLD].get("correctedBy")), [NEW], context)

        # 3. rust withdraws the goal; bun reads it gone and the rest kept.
        self.run_verb("rust", "cr-plan", "--cr", NEW, "--release", RELEASE, "--wave", "1",
                      "--title", "the declaring cr", "--withdraw", "goal",
                      "--agent", ORCHESTRATOR)
        rows, context = self.queue_rows("bun", ("goal", "corrects", "acs"))
        self.assertIsNone(rows[NEW].get("goal"), context)
        self.assertEqual(sorted(ids_in(rows[NEW].get("corrects"))), sorted([OLD, GHOST]),
                         context)
        self.assertEqual(rows[NEW].get("acs"), 4, context)

        # 4. mvn ends a VERIFY session bound to the CR's cycle with its count.
        plan_id, cycle_id = self.plan_cycle_done()
        self.run_verb("mvn", "session-start", "--agent", VERIFIER, "--role", "VERIFY",
                      "--cycle", str(cycle_id), "--cr", NEW)
        self.run_verb("mvn", "session-end", "--agent", VERIFIER, "--end-state", "done",
                      "--verdict", "PASS", "--acs-met", "3")
        self._fixture(
            "PATCH", f"/api/v2/projects/{key}/plans/{plan_id}/cycles/{cycle_id}",
            {"agentId": ORCHESTRATOR, "status": "done"}, "cycle done")
        self._fixture("POST", "/api/v2/milestones", {
            "projectKey": key, "agentId": ORCHESTRATOR, "type": "pre-merge-gate",
            "label": NEW, "outcome": "pass", "passed": 4, "failed": 0, "scope": "full",
            "context": {"cr": NEW, "cycleId": cycle_id}}, "green gate")

        # 5. go closes it with its late spec edits.
        axi, context = self.run_verb("go", "cr-close", "--commit", COMMIT, "--cr", NEW,
                                     "--late-spec-edits", "2", "--agent", ORCHESTRATOR)
        self.assertEqual(axi.get("lateSpecEdits"), 2, context)

        # 6. eda reads all of it back, and the closed plan holds the count.
        rows, context = self.queue_rows("eda", DECLARED_FACT_FIELDS)
        new = rows[NEW]
        self.assertIsNone(new.get("goal"), context)
        self.assertEqual(sorted(ids_in(new.get("corrects"))), sorted([OLD, GHOST]), context)
        self.assertEqual(
            (new.get("acs"), new.get("acsMet"), new.get("lateSpecEdits")), (4, 3, 2), context)
        self.assertIsNone(new.get("correctedBy"), context)
        old = rows[OLD]
        self.assertEqual(ids_in(old.get("correctedBy")), [NEW], context)
        for field in ("goal", "corrects", "acs", "acsMet", "lateSpecEdits"):
            self.assertIsNone(old.get(field), f"{OLD} never declared {field}; {context}")

        status, plans = _request(self.board.base, "GET",
                                 f"/api/v2/projects/{key}/plans?cr={NEW}")
        closed = [p for p in plans.get("plans") or [] if p.get("planId") == plan_id]
        self.assertEqual(len(closed), 1, f"{status} {plans!r}")
        self.assertEqual((closed[0].get("status"), closed[0].get("lateSpecEdits")),
                         ("closed", 2), f"the closed plan: {closed[0]!r}")


    def test_a_filed_cr_is_declared_on_by_its_name_alone_and_read_back_through_another_client(self):
        key = self.board.key
        self._fixture("POST", f"/api/v2/projects/{key}/queue/plan", {
            "cr": NAMED, "release": RELEASE, "wave": "2", "title": "the named cr",
            "points": 3, "agentId": ORCHESTRATOR}, "plan of the named cr")

        axi, context = self.run_verb(
            "python", "cr-plan", "--cr", NAMED, "--goal", "G-named", "--acs", "5",
            "--agent", ORCHESTRATOR)
        entry = axi.get("entry") or {}
        self.assertEqual(
            (entry.get("goal"), entry.get("acs"), entry.get("wave"), entry.get("title")),
            ("G-named", 5, "2", "the named cr"), context)

        rows, context = self.queue_rows("go", ("goal", "acs"))
        named = rows[NAMED]
        self.assertEqual(
            (named.get("goal"), named.get("acs"), named.get("wave"), named.get("title")),
            ("G-named", 5, "2", "the named cr"), context)

        status, queue = _request(self.board.base, "GET", f"/api/v2/projects/{key}/queue")
        held = [e for e in queue.get("entries") or [] if e.get("cr") == NAMED]
        self.assertEqual(len(held), 1, f"{status} {queue!r}")
        self.assertEqual((held[0].get("release"), held[0].get("points")), (RELEASE, 3),
                         f"the held entry: {held[0]!r}")


if __name__ == "__main__":
    unittest.main()
