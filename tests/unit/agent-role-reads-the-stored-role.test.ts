// `agentRole(agent)` (public/app-logic.mjs), the pure classification the
// event feed tints an agent's cards by (CR-CRU-044 §S2, CR-CRU-057 §S3): the
// STORED role decides, never the shape of the agent's id. The rendered feed is
// proven in tests/integration/agent-role.test.ts.
import { describe, test, expect } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

// ── Pure agentRole(agent) contract ──────────────────────────────────────

describe("app-logic — agentRole(agent), pure (CR-CRU-044 §S2 stored-role classification)", () => {
  test("the defect's regression case: a stored role wins over a conflicting id suffix — id ends '-GREEN', stored role 'RED' -> 'red', NEVER 'green'", () => {
    const result = AppLogic.agentRole({ agentId: "some-agent-suffix-GREEN", role: "RED" });
    expect(result).toBe("red");
    expect(result).not.toBe("green");
  });

  test("a stored role wins over the id even when the id does NOT match it: 'CR-CRU-041-C1-GREEN-bun' with stored role 'GREEN' classifies GREEN (the id doesn't END in '-GREEN', so a name-parsing guess would not have produced 'green' here either)", () => {
    // CR-CRU-057 §S3 — this premise-sanity assertion used to call
    // `AppLogic.phaseRole(...)` directly (unmodified, it returned null for
    // this id shape: the suffix regex requires the match at the very end
    // and this id ends in "-bun", not "-GREEN"). phaseRole is DELETED by
    // this CR, so the direct call is removed — the point this test pins
    // (a stored role decides even when the id shape disagrees or would
    // not itself have resolved a role) stands on its own without it.
    expect(AppLogic.agentRole({ agentId: "CR-CRU-041-C1-GREEN-bun", role: "GREEN" })).toBe("green");
  });

  test("stored role 'FIX' wins over an id containing a 'verify' segment — never 'verify'", () => {
    const result = AppLogic.agentRole({ agentId: "agent-verify-runner", role: "FIX" });
    expect(result).toBe("fix");
    expect(result).not.toBe("verify");
  });

  test("enum -> role mapping is pinned exactly: RED/GREEN/FIX/VERIFY map to the existing lowercase role vocabulary", () => {
    expect(AppLogic.agentRole({ agentId: "any-id", role: "RED" })).toBe("red");
    expect(AppLogic.agentRole({ agentId: "any-id", role: "GREEN" })).toBe("green");
    expect(AppLogic.agentRole({ agentId: "any-id", role: "FIX" })).toBe("fix");
    expect(AppLogic.agentRole({ agentId: "any-id", role: "VERIFY" })).toBe("verify");
  });

  test("enum -> role mapping is pinned exactly: 'ORCHESTRATOR' and 'report' render with NO role tint (null) — the existing 4-role vocabulary has no color for them", () => {
    expect(AppLogic.agentRole({ agentId: "any-id", role: "ORCHESTRATOR" })).toBeNull();
    expect(AppLogic.agentRole({ agentId: "any-id", role: "report" })).toBeNull();
    // NEGATIVE bound: an id-shape that WOULD resolve a role via the fallback
    // must NOT leak through — the stored (if unmapped) value still wins.
    expect(AppLogic.agentRole({ agentId: "some-agent-suffix-RED", role: "ORCHESTRATOR" })).toBeNull();
    expect(AppLogic.agentRole({ agentId: "some-agent-suffix-RED", role: "report" })).toBeNull();
  });

  test("precedence bound: a PRESENT but unrecognized stored role value still does NOT fall back to phaseRole(agentId) — present beats absent, even when unmapped", () => {
    // A stored role is only ever one of the server's validated enum values
    // in practice (C1 rejects anything else at registration), but the
    // precedence rule the spec pins ("phaseRole is consulted ONLY when the
    // stored role is absent") must hold even for this defensive case: the
    // value is PRESENT, so the id-based fallback must never fire.
    const result = AppLogic.agentRole({ agentId: "some-agent-suffix-RED", role: "banana" as unknown as string });
    expect(result).not.toBe("red");
    expect(result).toBeNull();
  });

  // CR-CRU-057 §S3 CONVERSION — this test's SUBJECT was the id-based
  // fallback ("role absent -> phaseRole(agentId) exactly as today"). That
  // fallback is deleted wholesale by this CR: a stored role is now the
  // ONLY classification source, so an absent role must classify
  // UNCLASSIFIED (null) even for id shapes that would previously have
  // parsed via the (now-gone) suffix/segment rules.
  test("role absent (key omitted, i.e. undefined) classifies UNCLASSIFIED (null) — CR-CRU-057 §S3 deletes the phaseRole(agentId) fallback entirely, so an id-shape that WOULD have parsed via the old suffix/segment rules must not resolve a role anymore", () => {
    expect(AppLogic.agentRole({ agentId: "CR-X-1-RED" })).toBeNull();
    expect(AppLogic.agentRole({ agentId: "CR-X-1-GREEN" })).toBeNull();
    expect(AppLogic.agentRole({ agentId: "CR-X-1-FIX" })).toBeNull();
    expect(AppLogic.agentRole({ agentId: "verify-agent" })).toBeNull();
    expect(AppLogic.agentRole({ agentId: "plain-agent-1" })).toBeNull();
  });

  // CR-CRU-057 §S3 CONVERSION — same fallback subject, for the explicit-null
  // shape (the legacy/pre-CR-044 round-trip per agent-role.test.ts §S1(d)).
  test("role explicitly null (the shape a legacy/pre-CR-044 row round-trips as, per agent-role.test.ts §S1(d)) classifies UNCLASSIFIED (null) — CR-CRU-057 §S3: no id-based fallback survives for this shape either", () => {
    expect(AppLogic.agentRole({ agentId: "CR-X-1-GREEN", role: null })).toBeNull();
    expect(AppLogic.agentRole({ agentId: "plain-agent-1", role: null })).toBeNull();
  });

  // CR-CRU-057 §S3 RETIRED (not converted): "bound: fallback path is
  // byte-for-byte phaseRole's own precise contract — a 'verify' SEGMENT
  // match (not substring) still applies through agentRole when role is
  // absent" pinned that the (now-deleted) phaseRole fallback correctly
  // special-cased non-matching id shapes ("unverified-agent",
  // "redteam-agent") when role was absent. With the fallback gone, EVERY
  // id resolves null when role is absent (see the converted test above) —
  // there is no separate "byte-for-byte phaseRole contract" left to bind,
  // so this test is removed rather than converted (converting it would
  // just re-assert the same universal-null result the test above already
  // covers, adding no distinguishing value).
});
