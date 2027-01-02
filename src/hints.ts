// CR-CRU-005 §S3 — contextual help[] hints, the single reviewable module.
// ALL v2 help[] wording lives HERE (src/v2.ts imports it) so the
// agent-facing next-step text is auditable in one place.

/**
 * CR-CRU-140 §S1 — the ONE sentence that names the read answering "what did
 * this cycle record". Written once and used twice — by the v2 root's
 * orientation and by every reply that hands back an `event: <id>` — because a
 * hint that drifts is worse than no hint (CR Risk), and two copies drift.
 *
 * It names the CYCLE query on purpose: the same reply also offers
 * `GET /api/v2/events/<id>`, which answers the narrower "what was in THIS
 * run". The reader whose question sent an orchestrator into the database on
 * 2026-09-17 — "what has this cycle recorded" — needs this one.
 */
const cycleEvidence =
  "GET /api/v2/events?project=<key>&cycleId=<id> — what one cycle recorded: its linked runs plus its declared boundary (ingested results are `events` rows; the `runs` table holds only the OPEN, in-flight row)";

/** One word a POSIX shell gives back as it is: letters, digits and `_.:/@+,=%-`, as the clients' own. */
const PLAIN_WORD = /^[\p{L}\p{N}_.:/@+,=%-]+$/u;

/**
 * `flag` with a value of the caller's, as a line a shell runs as printed:
 * the value bare when it is one plain word, else in single quotes, and given
 * as `--flag=<value>` when it begins with a dash, which a parser would read
 * as an option of its own. The clients write their lines the same way
 * (`shell_option`, clients/_crucible_next.py); every hint below that names a
 * caller's value in a command goes through it.
 */
export function shellOption(flag: string, value: string): string {
  const word = PLAIN_WORD.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
  return value.startsWith("-") ? `${flag}=${word}` : `${flag} ${word}`;
}

export const hints: Record<
  | "orientation"
  | "registered"
  | "roleRequired"
  | "afterRed"
  | "afterCompile"
  | "afterLint"
  | "readEvidence"
  | "unknownProject"
  | "archivedProject"
  | "coverageDropped"
  | "deletionDisabled"
  | "deletionNeedsApproval"
  | "onlyShippedRecord"
  | "abortNeedsApproval"
  | "gateFields"
  | "gateOutcomes"
  | "gateDecisionFields"
  | "afterGateDecision"
  | "illegalCycleTransition"
  | "planCycleNotFound"
  | "planFileInput"
  | "cycleInput"
  | "cycleStatus"
  | "plansStatusFilter"
  | "projectMetadataInput"
  | "duplicateOpenPlan"
  | "closedPlan"
  | "nonTerminalCycles"
  | "malformedBody"
  | "cycleLocked"
  | "cycleImmutable"
  | "cycleOneMutation"
  | "unknownCycleNoPlan",
  string[]
> = {
  /** GET /api/v2 — orientation for a fresh agent. */
  orientation: [
    "POST /api/v2/projects {name, key?, type?, sutRoot?} — create a project (key auto-generated when omitted)",
    "GET /api/v2/projects — projects with rollups (agentsOnline, agentsTotal, lastEvent — the newest test run or compile result, lastEventNotLint — the newest run that is not a lint record, latestGreenCoverage)",
    "POST /api/v2/agents/register {projectKey, agentId, role} — register an agent (role: RED | GREEN | FIX | VERIFY | ORCHESTRATOR | report)",
    cycleEvidence,
    "GET /api/v2/health — service health",
  ],
  /** CR-CRU-044 §S1 — a registration that declared no usable role. */
  roleRequired: [
    "POST /api/v2/agents/register {projectKey, agentId, role} — role must be exactly one of RED | GREEN | FIX | VERIFY | ORCHESTRATOR | report",
    "role declares WHAT the agent is doing; it is never guessed from the agentId's shape",
    "POST /api/v2/agents/heartbeat {projectKey, agentId} — heartbeat needs no role; it never re-declares (or blanks) the registered one",
  ],
  /** After register (and heartbeat): ingest hint + implicit-heartbeat note + unregister reminder. */
  registered: [
    "POST /api/v2/runs {projectKey, agentId, codec, data} — ingest a test run",
    "every ingest POST implicitly refreshes liveness — an explicit POST /api/v2/agents/heartbeat {projectKey, agentId, status?, message?} is only needed while idle",
    "POST /api/v2/agents/unregister {projectKey, agentId} — remove the agent when done",
    "GET /api/v2/agents?project=<key> — list agents with computed liveness",
  ],
  /** After a RED ingest. */
  afterRed: [
    "After GREEN, re-ingest — the dashboard shows the transition",
    "GET /api/v2/events/<id> — full failure detail (?depth=suites for counts, ?suite=<name> to expand one suite)",
  ],
  /**
   * CR-CRU-140 §S1 — attached by `evidenceResponse` to EVERY reply that hands
   * back an `event: <id>`, so the answer that gives a filer an id also says
   * how to read that evidence back.
   */
  readEvidence: [cycleEvidence],
  /** After a compile ingest. */
  afterCompile: [
    "compile events route to the compile panel — ingest the next test run to update the run verdict",
  ],
  /** After a lint ingest (a compile post naming its linter). */
  afterLint: [
    "lint records route to the Lint group on the Compile tab — post the next lint run after fixing its findings",
  ],
  /** 404/400 unknown project — the call that fixes it. */
  unknownProject: [
    "GET /api/v2/projects — list registered projects and their keys",
    "POST /api/v2/projects {name} — register a new project (key auto-generated)",
  ],
  /** CR-CRU-012 §S1b — 404 on an agent call against an archived project. */
  archivedProject: [
    "this project is archived — agent calls are rejected and never resurrect it",
    "POST /api/v2/projects/<key>/unarchive — explicitly restore the project first",
    "GET /api/v2/projects?archived=true — list archived projects",
  ],
  /** Coverage arrived on a failing run and was discarded by the store. */
  coverageDropped: ["coverage DISCARDED — coverage from a failing run is meaningless"],
  /** CR-CRU-008 §S4 — DELETE refused: the project's config gate is off. */
  deletionDisabled: [
    "run deletion is DISABLED for this project — runs are an immutable audit log by default, and this refusal is final until a human changes that",
    "only a human can enable it: the allowRunDeletion toggle in the project manager's edit form (or PATCH /api/v2/projects/<key> {allowRunDeletion: true}) — do NOT flip it yourself to force a delete",
  ],
  /** CR-CRU-008 §S4 — DELETE refused: no explicit user approval on the call. */
  deletionNeedsApproval: [
    "deleting a run permanently destroys audit history — never retry this call on your own initiative",
    "present the deletion to the user first; retry with {userApproved: true} ONLY after the user has explicitly approved this specific deletion",
  ],
  /** Release record removal refused: the record is its release's only shipped record. */
  onlyShippedRecord: [
    "this is the release's only shipped record — removing it would make a shipped release look unshipped, so never retry this call",
    "only a duplicate shipped record can be removed: GET /api/v2/projects/<key>/releases lists each label's records",
  ],
  /** CR-CRU-024 §S6 — abort refused: no explicit user approval on the call. */
  abortNeedsApproval: [
    "aborting discards a declared workflow and destroys its running plan — never retry this call on your own initiative",
    "present the abort to the user first; retry with {userApproved: true, reason, cause, specRef} ONLY after the user has explicitly approved this specific abort — cause is spec-design | gap-analysis, specRef the spec commit or §",
  ],
  /** CR-CRU-013 §S1 — a gate POST missing a required field. */
  gateFields: [
    "POST /api/v2/gates {projectKey, agentId, version?, context?, gate:{intent, outcome, steps:[…], fixes?, push?, pr?}} — record a no-mistakes gate outcome (top-level `version` names the release it gated)",
    "gate.intent, gate.outcome, and gate.steps are all required",
  ],
  /** CR-CRU-013 §S1 — a gate POST with an out-of-set outcome. */
  gateOutcomes: [
    "gate.outcome must be one of: checks-passed, passed, failed, cancelled",
  ],
  /** CR-CRU-162 §G4 — a gate-decision POST with a missing or ill-typed field. */
  gateDecisionFields: [
    "POST /api/v2/gate-decisions {projectKey, agentId, context?, decision:{runId, action, step?, findings?, addedFinding?, instructions?, reason?}}",
    "decision.runId (the no-mistakes run id) and decision.action (approve | fix | skip | answer) are required; findings is an array of finding ids; addedFinding is ONE JSON finding object",
  ],
  /** CR-CRU-162 §G5 — after a decision is recorded: where it is read back. */
  afterGateDecision: [
    "GET /api/v2/events/<gate event id> — a gate whose run carries this runId lists its decisions[], in posting order",
  ],
  /** CR-CRU-024 §S4 — an illegal per-cycle transition (e.g. active→pending). */
  illegalCycleTransition: [
    "cycles never retreat — a done/skipped/failed cycle is final and an active cycle cannot return to pending",
    "for rework, append a FIX cycle once the plan's VERIFY cycle is done: POST …/plans/<planId>/cycles {label, kind: \"fix\"}",
  ],
  /** CR-CRU-024 §S4 — 404 on an unknown plan or cycle in a plan/cycle route. */
  planCycleNotFound: [
    "GET …/plans?cr=<cr> — list this project's plans with their cycle ids",
    "check the planId and cycleId in the PATCH path resolve to a real plan/cycle",
  ],
  /** CR-CRU-024 §S4 — a malformed POST …/plans body (cr / cycles shape). */
  planFileInput: [
    "POST …/plans {cr, cycles:[{label, kind?}], title?, orchestrator?, wave?, track?} — file a cycle plan",
    "cr must be a non-empty string and cycles a non-empty array",
  ],
  /** CR-CRU-024 §S4 — a malformed cycle object (missing label / bad kind). */
  cycleInput: [
    "each cycle needs a non-empty label; kind is optional and one of: red-green | verify | fix (defaults to red-green)",
  ],
  /** CR-CRU-024 §S4 — a cycle PATCH with an out-of-set status. */
  cycleStatus: [
    "status must be one of: pending | active | done | skipped | failed",
  ],
  /** §S1 — GET …/plans?status= with a value outside the accepted set. */
  plansStatusFilter: [
    "status must be one of: open | closed | aborted — or omit it to list every plan",
    "GET …/plans?status=open — the work in flight; composes with ?cr=<cr> and ?track=<track>",
  ],
  /** §S2 — a PATCH …/metadata body refused before anything is written. */
  projectMetadataInput: [
    "PATCH /api/v2/projects/<key>/metadata {agentId, set?: {KEY: \"value\", …}, unset?: [\"KEY\", …]} — name at least one key in a non-empty set or unset",
    "every key is an environment-variable name (^[A-Z][A-Z0-9_]*$), every set value a string, and no key appears in both set and unset",
    "CRUCIBLE_PROJECT_KEY is refused — a project's identity stays local, never in its metadata",
    "the map is readable by anything that reaches the board: hold non-secret facts only",
  ],
  /** CR-CRU-024 §S4 — a second open plan filed for a cr that already has one. */
  duplicateOpenPlan: [
    "one open plan per cr — close the existing open plan (PATCH …/plans/<planId> {status:\"closed\"}) before filing another",
    "or, once its VERIFY cycle is done, append a FIX cycle to the existing plan: POST …/plans/<planId>/cycles {label, kind: \"fix\"}",
  ],
  /** CR-CRU-024 §S4 — a mutation aimed at an already-closed plan. */
  closedPlan: [
    "this plan is closed — closed plans are immutable except retroactive wave backfill",
    "file a new plan for further work: POST …/plans {cr, cycles:[…]}",
  ],
  /**
   * CR-CRU-024 §S4 — a close blocked by cycles still non-terminal.
   * CR-CRU-048 §S2 — names abort as the sanctioned remedy: there is no --force,
   * so a plan whose remaining cycles will never run is abandoned via abort.
   */
  nonTerminalCycles: [
    "transition every listed cycle to a terminal state (done | skipped | failed) before closing the plan",
    "GET …/plans?cr=<cr> — inspect the cycles still open",
    "if the listed cycles will never run, abandon the plan instead: POST …/plans/<planId>/abort {userApproved: true, reason, cause, specRef} — present the abort to the user first and send it ONLY after explicit approval; an abort is a recorded process failure",
  ],
  /** CR-CRU-024 §S4 — an unparseable JSON request body on a plan/cycle route. */
  malformedBody: [
    "send a valid JSON body with content-type: application/json",
  ],
  /** CR-CRU-024 §S3.2 — a label edit aimed at the LOCKED active cycle. */
  cycleLocked: [
    "the active cycle is locked while it runs — confirm it (done) or fail it first, then edit",
    "a rename is a recorded plan change, legal on a PENDING cycle only: PATCH …/cycles/<id> {label, reason, cause, specRef}",
  ],
  /** CR-CRU-024 §S3.2 — a label edit aimed at a terminal (history) cycle. */
  cycleImmutable: [
    "done/skipped/failed cycles are immutable history — their labels are frozen",
    "for rework, append a FIX cycle once the plan's VERIFY cycle is done: POST …/plans/<planId>/cycles {label, kind: \"fix\"}",
  ],
  /** CR-CRU-024 §S3.2 — a body carrying BOTH label and status. */
  cycleOneMutation: [
    "one mutation per call — send either {label} (rename) or {status} (transition), never both",
    "PATCH …/cycles/<id> {label} to rename, then PATCH …/cycles/<id> {status} to transition",
  ],
  /** CR-CRU-024 §S7 — an unknown cycleId ingest when the project has no open plan. */
  unknownCycleNoPlan: [
    "context.cycleId matched no cycle — this project has no open plan to link a run to",
    "file a plan first (POST …/plans {cr, cycles:[…]}) or omit context.cycleId",
  ],
};

/**
 * CR-CRU-024 §S1+§S2 — activation-guard help[] parameterized by the sibling
 * cycle the refusal names. Kept here so ALL agent-facing next-step wording
 * stays auditable in this one module.
 */
export const cycleHints = {
  /** §S1 — an earlier sibling is still pending; offer activate-first or skip. */
  outOfOrder: (earlier: number): string[] => [
    `activate cycle ${earlier} first — cycles activate in ascending order`,
    `or, only if a spec change the user approved made it obsolete, skip cycle ${earlier} (pending→skipped with reason, cause and specRef — a recorded process failure), then retry this activation`,
  ],
  /** §S2 — another cycle is already active; offer the terminal-transition path. */
  alreadyActive: (active: number): string[] => [
    `cycle ${active} is already active — a plan runs one cycle at a time`,
    `transition cycle ${active} to a terminal state (done | skipped | failed) first, then retry`,
  ],
  /**
   * §S3.1 — insert-before targeted the active cycle (or a seq-earlier sibling);
   * a new pending cycle must land AFTER the active one to keep the order invariant.
   */
  insertBeforeActive: (active: number): string[] => [
    `cycle ${active} is active — insert the new cycle after it, not before`,
    `target a cycle that sits after the active cycle ${active} in the plan order`,
  ],
  /**
   * §S7 — a run ingest's context.cycleId matched no cycle in any of the
   * project's plans; name the open plan (cr) and its known cycle ids so a
   * mis-set explicit cycleId can be corrected to a real one — or the caller
   * re-registered bound to it (CR-CRU-056: the server stamps the binding).
   */
  unknownCycle: (cr: string, cycleIds: number[]): string[] => [
    `context.cycleId matched no cycle in this project's plans — the open plan ${cr} has cycle ids: ${cycleIds.join(", ")}`,
    "register bound to the intended cycle (--cycle <id> from that list) and the server stamps the attachment for you, or send one of those ids as context.cycleId",
  ],
  /**
   * §S7 — an accepted ingest referenced a TERMINAL (done/skipped/failed) cycle:
   * late ingests are legal, but the explicit cycleId is almost certainly stale.
   * CR-CRU-056: the current mechanism is a registration BOUND to the ACTIVE
   * cycle, so the remedy is a re-registration, not an exported env var.
   */
  staleCycle: (cycleId: number): string[] => [
    `context.cycleId ${cycleId} references a CLOSED cycle — the run was stored, but the explicit cycleId you sent is likely stale`,
    "find the ACTIVE cycle (GET …/plans?cr=<cr>) and re-register bound to it (--cycle <id>) — the server then stamps the attachment on every ingest",
  ],
  /**
   * CR-CRU-056 §S1 — a register binding targeted a cycle that was never
   * activated; name the concrete transition that would make it bindable.
   */
  bindPendingCycle: (cycleId: number, planId: number): string[] => [
    `cycle ${cycleId} is pending — activate it first: PATCH …/plans/${planId}/cycles/${cycleId} {status: "active"}`,
    "then retry the registration with the same cycleId",
  ],
  /**
   * CR-CRU-056 §S1 — a register binding targeted a TERMINAL cycle; name its
   * actual status and point at the plan's live cycle instead.
   */
  bindTerminalCycle: (cycleId: number, status: string): string[] => [
    `cycle ${cycleId} is ${status} — a terminal cycle takes no new agents`,
    "bind to the plan's ACTIVE cycle instead (GET …/plans?cr=<cr> to find it), or activate the next cycle first",
  ],
  /**
   * CR-CRU-056 §S1 — a register binding targeted a cycle whose plan is no
   * longer open; name the plan and its status.
   */
  bindClosedPlan: (cr: string, planId: number, planStatus: string): string[] => [
    `plan ${cr} (id ${planId}) is ${planStatus} — its cycles take no new agents`,
    "bind to an ACTIVE cycle of an OPEN plan (GET …/plans to find one), or file a new plan first",
  ],
  /**
   * CR-CRU-056 §S2 — a TDD-role (RED/GREEN/FIX/VERIFY) registration arrived
   * UNBOUND. State-derived: name the project's actual ACTIVE cycle id(s) when
   * any exist; otherwise say to activate one first. Always names `--cycle`.
   */
  unboundTddRole: (role: string, activeCycleIds: number[]): string[] =>
    activeCycleIds.length > 0
      ? [
          `role ${role} must register bound to a cycle — this project's ACTIVE cycle id(s): ${activeCycleIds.join(", ")}`,
          `retry the registration with --cycle ${activeCycleIds[0]} (wire: register {cycleId})`,
        ]
      : [
          `role ${role} must register bound to a cycle — but NO cycle is active in this project`,
          'activate one first (PATCH …/plans/<planId>/cycles/<id> {status: "active"}), then register with --cycle <id>',
        ],
  /**
   * CR-CRU-056 §S3 — a BOUND agent's ingest carried an explicit
   * context.cycleId CONFLICTING with its registered binding; name BOTH ids.
   */
  bindingConflict: (boundCycleId: number, explicitCycleId: number): string[] => [
    `your registration is bound to cycle ${boundCycleId} but this ingest carried context.cycleId ${explicitCycleId} — the server stamps the binding, so a conflicting explicit id is refused`,
    `omit context.cycleId (the server attaches cycle ${boundCycleId} for you), or re-register bound to cycle ${explicitCycleId} if that is really where this run belongs`,
  ],
  /**
   * CR-CRU-056 §S3 — a BOUND agent ingested after its cycle left the active
   * state (done/skipped/failed, or its plan closed): refuse, never spill.
   */
  staleBinding: (cycleId: number, state: string): string[] => [
    `your bound cycle ${cycleId} is ${state} — the run was NOT stored (a stale binding never spills into another cycle)`,
    "re-register bound to the cycle this run belongs to (an ACTIVE cycle of an OPEN plan), then re-ingest",
  ],
};

/**
 * The `in-flight` refusal's help[]: one lane holds one open CR, so free the
 * lane by closing or aborting the holder, and read `next` for what the board
 * holds.
 */
export const laneHints = {
  inFlight: (openCr: string): string[] => [
    `close ${openCr}'s plan: cr-close ${shellOption("--cr", openCr)} --commit <sha> --agent <agentId>`,
    `or abort it: abort ${shellOption("--cr", openCr)} --user-approved --reason <reason> --cause <spec-design|gap-analysis> --spec-ref <ref> --agent <agentId>`,
    `run next to see what the board holds`,
  ],
};

/**
 * CR-CRU-116 §S3 — the WAVE-scope refusals' help[], in the same shape and the
 * same wording style `cycleHints` uses one container down: name the concrete
 * move that would make the write legal, then the alternative. Parameterized by
 * the wave and the cr the refusal names, both read off the QUEUE entry.
 */
export const waveHints = {
  /**
   * §S1 — another wave holds the open work; offer the plan-closing move. A
   * Solo project has one lane, so a second CR of the active wave is refused
   * too and is never offered. A multi-track project may file a plan for a CR
   * of the active wave on a free track; the requested CR is in another wave,
   * so it is refused on every track and is never offered.
   */
  alreadyActive: (wave: string, cr: string, multiTrack: boolean): string[] => [
    `close or abort ${cr}'s open plan first — wave ${wave} holds the open work, and one wave is active at a time`,
    ...(multiTrack
      ? [`or file a plan for a CR of wave ${wave} on a free track — wave ${wave} is active and one lane holds one open CR`]
      : []),
  ],
  /** §S2 — an earlier wave is still unfinished; land it or declare it dead. */
  outOfOrder: (wave: string, cr: string): string[] => [
    `land ${cr} first — waves open in ascending order, and wave ${wave} still holds it unfinished`,
    `or declare ${cr} dead (lifecycle VOID | SUPERSEDED), then retry this plan`,
  ],
};

/**
 * CR-CRU-052 §S1 — the DOUBLE gate on `DELETE /api/v2/projects/<key>`, the
 * most destructive route in the system. Both refusals are state-derived: they
 * name the project the caller actually aimed at (key + name) and the ONE
 * concrete call that moves it to the next state, so a refused agent never has
 * to guess which of the two gates it tripped.
 */
export const projectDeleteHints = {
  /** Gate 1 — the project is still live; archive is the deliberate first step. */
  notArchived: (key: string, name: string): string[] => [
    `project ${name} (${key}) is NOT archived — deleting a live project is refused, and deletion is irreversible (archive is the reversible one)`,
    `archive it first: POST /api/v2/projects/${key}/archive — then live without it before deleting`,
    "do NOT archive-then-delete in one breath to get past this gate; the two steps exist so the removal is deliberate",
  ],
  /** Gate 2 — archived, but the call carried no explicit user approval. */
  needsApproval: (key: string, name: string): string[] => [
    `deleting project ${name} (${key}) permanently destroys its events, agents, plans, plan cycles and rollups — never retry this call on your own initiative`,
    `present the deletion to the user first; retry DELETE /api/v2/projects/${key} with {userApproved: true} ONLY after the user has explicitly approved this specific deletion`,
    `if you only want it off the board, it is already archived — POST /api/v2/projects/${key}/unarchive restores it, deletion does not`,
  ],
};

/**
 * CR-CRU-059 §S1 — identity refusals. `identity.source` is optional, but a
 * DECLARED value outside `IDENTITY_SOURCES` is refused at the route boundary
 * (nothing stored). The help is state-derived: it names the RECEIVED value
 * verbatim alongside the whole accepted set, so the caller can see exactly
 * which of its own strings drifted (CR-CRU-054's `"openclaw"` was the case
 * that shipped for months).
 */
export const identityHints = {
  invalidSource: (received: unknown, sources: readonly string[]): string[] => [
    `identity.source ${JSON.stringify(received)} is not a known source — it must be exactly one of ${sources.join(" | ")}`,
    `re-register with --source <one of ${sources.join(" | ")}> (wire: register {identity:{source}}); nothing was stored`,
    "identity.source stays OPTIONAL — omit it entirely rather than inventing a value",
  ],
};

/**
 * CR-CRU-130 §S4/§S5 — milestone-vocabulary refusals, RESOLVED and never
 * held. A milestone type is a project's own word for a dated goal, declared as
 * configuration, so a help string that ENUMERATED it would be a second
 * vocabulary: the copy these replaced omitted `release` from the day
 * CR-CRU-074 accepted it, and a refused caller was handed a `help[]` naming a
 * different set from the message beside it, in one response. The accepted set
 * arrives from the SAME read the validator measured the request against
 * (`Store.acceptedMilestoneTypes`), exactly as `identityHints.invalidSource`
 * takes the sources it names.
 */
export const milestoneHints = {
  /** §S4 — a milestone POST with no type, or one this project never declared. */
  types: (accepted: readonly string[]): string[] => [
    "POST /api/v2/milestones {projectKey, agentId, type, label?, commit?, context?} — record a workflow milestone",
    `type must be one of: ${accepted.join(", ")}`,
    "a release's crs is an optional cross-check and is never stored: the board derives a release's CRs (GET /api/v2/projects/<key>/releases crs), and a crs that differs is answered with a crs-differ warning",
    "a type this project has not declared is refused rather than filed under a catch-all — declare your own vocabulary: PATCH /api/v2/projects/<key> {milestoneTypes: [\"your-type\", …]}",
    "GET /api/v2/projects reads back what this project declared; the refusal above names the whole accepted set, declared and reserved alike",
  ],
  /** §S4 — a declaration trying to take a name the SERVER derives from. */
  reservedType: (type: string, derives: string): string[] => [
    `${type} is a RESERVED milestone type — the server derives ${derives} from that exact name, so a project can neither declare, shadow nor remove it`,
    "nothing was declared: re-send PATCH /api/v2/projects/<key> {milestoneTypes: […]} without the reserved name — the whole declaration is refused, so a legitimate type beside it is not left half-applied",
    "a reserved type stays recordable by every project — it never has to be declared to be used",
  ],
  /** A gate milestone whose `scope`, `suites` or a scope selection is ill-formed: nothing was recorded. */
  gateShape: (): string[] => [
    "nothing was recorded: the whole milestone is refused when its scope, suites, scopeSelection or wouldScope is ill-formed",
    "a well-formed scope and suites are welcome: scope is \"full\" or \"scoped\"; suites is a non-empty list of {target, outcome, passed?, failed?, failingTests?}",
    "each entry: target a non-empty string; outcome \"pass\" or \"fail\"; passed and failed both non-negative integers, or both absent (only on \"fail\"); failingTests a list of strings",
    "either may be left out (suites may come without scope), but neither may be null",
    "scopeSelection and wouldScope, each optional and never null: {scope: \"full\"|\"scoped\", reason: \"full-glob\"|\"unmapped\"|\"all-ignored\"|\"no-narrowable-suite\"|null, base: a non-empty string, changedPaths: a non-negative integer, suites: {<suite>: [globs]}, full: [strings], unmapped: [strings], units?: {<suite>: {<unit>: [changed paths]}}, upstream?: the shape of units, the units the build also ran because the reached ones depend on them, ranWhole?: {<suite>: a non-empty string}} — units, upstream and ranWhole are never null",
  ],
  /** A `release-gate` milestone whose `releaseGate` is ill-formed: nothing was recorded. */
  releaseGateShape: (): string[] => [
    "nothing was recorded: a release-gate milestone is refused whole when its releaseGate is ill-formed",
    "POST /api/v2/milestones {projectKey, agentId, type: \"release-gate\", label: <a proposed or shipped release>, releaseGate}",
    "releaseGate: {gateRun: a non-empty string, base: a non-empty string, baseTag?: a string, noMistakesRun?: a string, head?: a non-empty string (the commit the gate ran on), outcome: \"running\"|\"passed\"|\"stopped\", stages, fixes, stopped}",
    "stages: the stages reached, in order, each {stage, status, durationMs?, detail?} — stage one of intent, rebase, review, test, document, lint, release-checks, verification, in that order with no repeat (push, pr and ci are never stages); status \"passed\"|\"failed\"|\"skipped\"|\"running\"; durationMs a non-negative integer; detail a string",
    "fixes: a list of {sha, subject}, both non-empty strings; stopped: a list of {id, step, severity, file, description}, all strings, file may be empty",
  ],
  /** A `release-gate` milestone filed under a label the board holds no release for. */
  releaseGateLabel: (label: string): string[] => [
    `the board holds no release ${label}, proposed or shipped — nothing was recorded`,
    "GET /api/v2/projects/<key>/release-proposals and GET /api/v2/projects/<key>/releases list the labels a release-gate record can be filed under",
  ],
  /** A provenance repair that matched no delivered record of its label: nothing was written. With no label, `<label>` is left to fill in. */
  unmatchedRepair: (label: string | undefined): string[] => [
    `milestone --type release ${label === undefined ? "--label <label>" : shellOption("--label", label)} --repair-provenance --commit <sha> …`,
  ],
  /** A lost landing recorded for a CR whose landing the board already holds: nothing was written. */
  landingHeld: (cr: string): string[] => [
    `GET /api/v2/projects/<key>/plans?cr=${cr} and GET /api/v2/projects/<key>/milestones?type=cr-merged&label=${cr} show the landing the board holds — a closed plan with a merge, or a cr-merged record`,
    "a lost landing is recorded only for a shipped CR the board holds no landing for",
    "a closed CR's missing cr-merged marker is recorded with its closed plan's own merge commit",
  ],
  /** A landing posted from its merge with a malformed `mergedAt` or no `label`: nothing was written. */
  landingShape: (): string[] => [
    "a landing recorded from its merge carries `label` (the CR id, a non-empty string) and `mergedAt` (the merge's committer date in epoch seconds, a non-negative integer)",
    "milestone --type cr-merged --cr <cr> --label <cr> --commit <merge-sha> reads both from git",
  ],
  /** A lost landing recorded for a CR no stored release names: nothing was written. */
  landingUnshipped: (cr: string): string[] => [
    `GET /api/v2/projects/<key>/releases lists the CRs each stored release names — ${cr} must be one of them`,
    "a CR that has not shipped lands through cr-close, which closes its plan with the merge",
  ],
};

/**
 * CR-CRU-056 §S2b/§S3b — registered-caller refusals. Every mutating workflow
 * verb and every ingest surface requires a LIVE registered caller; the help
 * is state-derived (names the offending agentId when the request carried one)
 * and always names registration as the next step.
 */
export const authHints = {
  /** §S2b/§S3b — the request carried no agentId, or one with no live row. */
  unregisteredCaller: (agentId: string | undefined): string[] => [
    agentId === undefined
      ? "this verb requires a registered caller — send your agentId in the request body"
      : `agentId ${agentId} has no live registration in this project (never registered, unregistered, or pruned) — nothing was stored or changed`,
    "register first: POST /api/v2/agents/register {projectKey, agentId, role} (role: RED | GREEN | FIX | VERIFY | ORCHESTRATOR | report; TDD roles register bound with cycleId)",
    "then retry this call with that same agentId in the body",
  ],
};

/** An orchestrator's event: its post, and the read. */
export const orchestratorEventHints = {
  /** An event with a missing or ill-typed field, or a cycle the project does not hold. */
  fields: [
    "POST /api/v2/orchestrator-events {projectKey, type, reporter, text, cycleId?, cr?, at?}",
    "type, reporter and text are texts of more than blanks, the type in the reporter's own words; reporter is the reporter's agent id on the board, such as mainline, the id a message's orchestrator reads as (WORKFLOW_ORCHESTRATOR); cycleId is a cycle of this project's plans, in any state; at is epoch milliseconds",
  ],
  /** A page of events read from a cursor no page answered. */
  page: [
    "GET /api/v2/projects/<key>/orchestrator-events?cycleId=&cr=&since=&until=&limit=<n> — the newest page, and next, the cursor of the older ones",
    "GET /api/v2/projects/<key>/orchestrator-events?before=<next>&limit=<n> — the page after, and its own next",
  ],
  /** After an event is recorded: where it is read back. */
  afterRecord: ["GET /api/v2/projects/<key>/orchestrator-events — the project's events, newest first"],
};

/** A message Sandesh carries: its post, and a project's read. */
export const messageHints = {
  /** A record that is not a JSON object, or a field missing, ill-typed or out of range. */
  fields: [
    "POST /api/v2/messages {version: 1, store, id, inReplyTo?, sentAt, kind?, subject, from: {address, project}, recipients: [{address, project, role}, …]}",
    "id and inReplyTo are whole numbers above 0; sentAt is UTC to the second (2026-12-19T03:22:56Z), no more than 5 minutes ahead of the board's clock; kind is request | directive | fyi | reply; role is to | cc; recipients holds at least one",
    "subject holds at most 1000 characters; recipients holds at most 100; store, and each address and project, hold at most 500 characters each",
  ],
  /** A page of messages read from a malformed cursor. */
  page: [
    "GET /api/v2/projects/<key>/messages?since=&until=&limit=<n> — the newest page, and next, the cursor of the older ones",
    "GET /api/v2/projects/<key>/messages?before=<next>&limit=<n> — the page after, and its own next",
  ],
  /** After a message is filed, or found filed already: where it is read back. */
  afterRecord: [
    "GET /api/v2/projects/<key>/messages — the messages a project's SANDESH_PROJECT metadata names, newest first",
  ],
};

/**
 * An agent's session: its start, state, spend and end reports, and the read. Each
 * refusal names the call that fixes it, and each answer the read that shows it.
 */
export const sessionHints = {
  /** A start with a missing or ill-typed field. */
  startFields: [
    "POST /api/v2/sessions/start {projectKey, agentId, role, actor?, harness?, provider?, model?, effort?, billing?, cap?:{costUsd?, tokens?}, startedAt?, cycleId?, cr?, spend?, dispatchedBy?}",
    "role is one of RED | GREEN | FIX | VERIFY | ORCHESTRATOR | report; actor is agent | orchestrator; billing is plan | pay-per-token; startedAt is epoch milliseconds; dispatchedBy names who dispatched the session by its agent id on the board, such as mainline, the id a message's orchestrator reads as (WORKFLOW_ORCHESTRATOR)",
  ],
  /** A spend report with a missing or ill-typed figure. */
  spendFields: [
    "POST /api/v2/sessions/spend {projectKey, session | agentId, spend:{tokens?:{input?, output?, cacheRead?, cacheCreation?, thinking?}, contextTokens?, costUsd?}}",
    "every figure is a running total so far, 0 or more; token counts are whole numbers; a figure left out keeps its last value; a spend gives at least one figure, and no field it does not have",
  ],
  /** A state report with a missing or ill-typed field. */
  stateFields: [
    "POST /api/v2/sessions/state {projectKey, session | agentId, state, message?}",
    "state is one of working | blocked | done; message is a short non-empty text; done is a state, not an end",
  ],
  /** A state report on a session that has ended. */
  stateAfterEnd: (sessionId: string): string[] => [
    `session ${sessionId} has ended, and an end is final; a state is reported on an open session`,
    `GET /api/v2/projects/<key>/sessions/${sessionId} — the end it holds`,
  ],
  /** An end with a missing or ill-typed field. */
  endFields: [
    "POST /api/v2/sessions/end {projectKey, session | agentId, endState, endedAt?, verdict?, acsMet?, spend?}",
    "endState is one of done | abandoned | unknown; endedAt is epoch milliseconds, no earlier than the session's start; acsMet is a whole number",
  ],
  /** A report that names neither a session nor an agent. */
  noTarget: [
    "name the session the start answered as `session`, or the agent as `agentId` to mean its open session",
  ],
  /** A session id the project does not hold. */
  unknownSession: (sessionId: string): string[] => [
    `no session ${sessionId} in this project — GET /api/v2/projects/<key>/sessions lists the project's sessions`,
  ],
  /** A report naming a session and an agent that is not its own. */
  notTheAgentsSession: (sessionId: string, agentId: string): string[] => [
    `session ${sessionId} is ${agentId}'s — name it with agentId "${agentId}", or by its id alone`,
    `GET /api/v2/projects/<key>/sessions/${sessionId} — whose session it is`,
  ],
  /** An agent id with no open session. */
  noOpenSession: (agentId: string): string[] => [
    `${agentId} has no open session — name the session by its id (an ended session still takes spend), or start one: POST /api/v2/sessions/start {projectKey, agentId: "${agentId}", role}`,
    `GET /api/v2/projects/<key>/sessions?agentId=${agentId} lists its sessions`,
  ],
  /** A second end that disagrees with the first. */
  ended: (sessionId: string, fields: readonly string[]): string[] => [
    `session ${sessionId} has ended already, and an end is final; this end differs in ${fields.join(", ")}`,
    `GET /api/v2/projects/<key>/sessions/${sessionId} — the end it holds`,
  ],
  /** A cycle whose CR is not the CR the start named. */
  crMismatch: (cycleId: number, cr: string): string[] => [
    `cycle ${cycleId} belongs to ${cr}: name that CR, or leave cr out and the cycle's CR is taken`,
  ],
  /** A page of a session's telemetry read from a cursor no page answered. */
  telemetryPage: (sessionId: string): string[] => [
    `GET /api/v2/projects/<key>/sessions/${sessionId} — its newest reports, and telemetryNext, the cursor of the older ones`,
    `GET /api/v2/projects/<key>/sessions/${sessionId}/telemetry?before=<next>&limit=<n> — the page after, and its own next`,
  ],
  /** After a report is stored: where the session is read back. */
  afterReport: (sessionId: string): string[] => [
    `GET /api/v2/projects/<key>/sessions/${sessionId} — the session as it stands`,
  ],
};

/**
 * The first move every orchestrator-only refusal hands back: re-declare the
 * caller with the role the route requires. Shared by the roadmap and the
 * project-metadata refusals so both name the same call, word for word.
 */
const reDeclareRole = (agentId: string, role: string | undefined, required: string): string =>
  role === undefined
    ? `POST /api/v2/agents/unregister {projectKey, agentId} then re-register ${agentId} with role ${required} — its row predates declared roles and carries none, and a role is never fabricated`
    : `re-register ${agentId} with role ${required}: POST /api/v2/agents/register {projectKey, agentId, role: "${required}"} — it currently holds ${role}`;

/**
 * CR-CRU-091 §S3/§S8 — the roadmap-registration refusals. Every entry is
 * STATE-DERIVED (AXI P9): it names the state actually found — the role the
 * caller holds, the release nobody proposed, the container the cr really sits
 * in — and offers the concrete next CALL that fixes it, never an explanation
 * of the rule. The server emits no templates of its own beyond these next
 * steps (§S6's division of labour); the asking stays the client's.
 */
export const roadmapHints = {
  /**
   * §S3 — a registered caller whose role is not ORCHESTRATOR. `role` is the
   * one it declared, or undefined for a pre-CR-044 row that declared none —
   * which is refused rather than assumed, so the help says so out loud.
   */
  notOrchestrator: (agentId: string, role: string | undefined, required: string): string[] => [
    reDeclareRole(agentId, role, required),
    "roadmap registration is orchestrator work: release-propose, release-start, cr-plan, wave-sequence, cr-supersede and cr-void all require it",
    "an agent already exercising a TDD role should hand the call to its orchestrator rather than re-declaring its own role",
  ],
  /**
   * CR-CRU-118 §S1/§S5 — a declaration carrying NO release at all, at either
   * door: `cr-plan` (the field is absent) and the bulk post (an entry the
   * write would INSERT with none). The sibling one field lower
   * (`unproposedRelease`) answers a label nobody PROPOSED; this one answers an
   * ABSENT label, so it interpolates none and shares that refusal's
   * `release-proposals` line VERBATIM — one question, one route named. §S5
   * forbids a bare 400: the move that fixes absence is naming a live
   * proposal, or proposing the container that is missing.
   */
  missingRelease: [
    `GET /api/v2/projects/<key>/release-proposals — the live proposals a CR can be planned into`,
    `cr-plan --cr <cr> --release <v> --wave <n> --title <brief> — every CR names the release it targets`,
    `release-propose --label <v> — propose the super container first when none of the live ones is the target`,
  ],
  /**
   * CR-CRU-118 §S4/§S5 — a `release-propose` carrying NO `targetAt` at all.
   * Distinct from the SHAPE complaint a malformed value earns ("epoch
   * SECONDS"): absence and nonsense are different findings needing different
   * next moves, so the caller who typed nothing is handed the runnable call
   * with the flag in it rather than a unit lecture about a value it never
   * sent. Published here like every other roadmap refusal so five clients
   * render one wording instead of the route inventing a second inline.
   */
  missingTarget: [
    `release-propose --label <v> --target <YYYY-MM-DD> — the date this release is aiming at, in epoch SECONDS on the wire as \`targetAt\``,
    `--target also takes an ISO-8601 date or datetime; the client reads it to the same integer, and a revision retires its predecessor rather than editing it`,
    `GET /api/v2/projects/<key>/release-proposals — the live proposals and the targets they already declared`,
  ],
  /** §S8/AC6 — a cr-plan or wave-sequence naming a release nobody proposed. */
  unproposedRelease: (label: string): string[] => [
    `release-propose ${shellOption("--label", label)} — the super container must exist before a CR can target it`,
    `GET /api/v2/projects/<key>/release-proposals — the live proposals a CR can be planned into`,
    `a release that has already SHIPPED is settled history and is no longer a plannable target for ${label}`,
  ],
  /** A cr-plan by name alone for a CR the board does not hold. */
  unfiledCr: (cr: string): string[] => [
    `cr-plan ${shellOption("--cr", cr)} --release <v> --wave <n> --title <brief> — a CR not filed names its release, wave and title`,
    `GET /api/v2/projects/<key>/queue — the CRs the board holds, each declared on by its name alone`,
  ],
  /** A cr-plan that would change a shipped CR's release, wave, title or points. */
  shippedCrStands: (cr: string): string[] => [
    `cr-plan ${shellOption("--cr", cr)} --goal <id> --corrects <cr,…> --acs <n> — a shipped CR takes its goal, corrections and ACs, by its name alone`,
    `cr-plan ${shellOption("--cr", cr)} --withdraw goal,corrects,acs — any of the three, withdrawn`,
  ],
  /** A cr-plan by name alone that would change the points of a CR left unmerged in a shipped release. */
  unmergedInShippedRelease: (cr: string): string[] => [
    `cr-plan ${shellOption("--cr", cr)} --release <v> --wave <n> --title <brief> — plan it into a live release first; its points can change there`,
    `GET /api/v2/projects/<key>/release-proposals — the live proposals a CR can be planned into`,
    `cr-plan ${shellOption("--cr", cr)} --goal <id> --corrects <cr,…> --acs <n> — where it sits, it takes its goal, corrections and ACs, by its name alone`,
  ],
  /** §S4/AC7 — wave-sequence naming a cr the container does not hold. */
  unsequenceableCr: (cr: string, planned: string | undefined, container: string): string[] => [
    planned === undefined
      ? `cr-plan ${shellOption("--cr", cr)} --release <v> --wave <n> --title <brief> — sequencing never plans, so ${cr} needs a row before it can hold a position`
      : `cr-plan ${shellOption("--cr", cr)} --release <v> --wave <n> --title <brief> to move it into ${container}, or re-send --crs without it — it is planned into ${planned}`,
    `GET /api/v2/projects/<key>/queue — the crs actually registered in ${container}`,
  ],
  /**
   * §S4 / CR-CRU-095 §S3 — a wave whose next seq would leave its block: the
   * ONE `help[]` `wave-sequence`, the bulk post and `cr-plan` all carry beside
   * `waveOverflowMessage`. `seq` is the value that would leave the block.
   */
  waveOverflow: (container: string, seq: number): string[] => [
    `split ${container} across two waves: cr-plan --cr <cr> --release <v> --wave <n+1> --title <brief> moves a cr out, then re-send --crs for each wave`,
    `seq ${seq} is past the block a wave's seq values live in — nothing was written, so the stored order is still the last authored one`,
  ],
  /**
   * §S5 — the ONE finding that refuses: a dependency cycle. CR-CRU-106 §S2b —
   * the remedy names `cr-depends`, the axis's own verb: it used to send the
   * caller back through the bulk queue post, and a natively-authored project
   * has no queue to re-post.
   */
  dependencyCycle: (members: string[]): string[] => [
    `cr-depends ${members[0] === undefined ? "--cr <cr>" : shellOption("--cr", members[0])} --on <corrected set> — re-declare the WHOLE set without the edge that closes the ring; the cycle is ${members.join(" → ")}`,
    "every other dependency finding is accepted and reported — a cycle is the only one that refuses, because no order can satisfy it",
  ],
  /** §S3/AC14 — a lifecycle verb aimed at a cr a cut release already shipped. */
  shippedCr: (cr: string, label: string): string[] => [
    `GET /api/v2/projects/<key>/releases — ${cr} is settled fact in ${label}: a shipped release's recorded list names it`,
    `record the successor's own intent instead: cr-plan --cr <new> --release <v> --wave <n> --title <brief>`,
  ],
  /** §S3 — supersede/void aimed at a cr that was never registered. */
  unregisteredCr: (cr: string): string[] => [
    `cr-plan ${shellOption("--cr", cr)} --release <v> --wave <n> --title <brief> — a lifecycle disposition belongs to a registered cr, and neither verb creates one`,
    "GET /api/v2/projects/<key>/queue — the crs this project actually holds",
  ],
};

/**
 * §S6 — a non-orchestrator's project-metadata write. Its own words, not the
 * roadmap's: the refusal names the metadata write and `project-meta`, and
 * says a read needs no role at all.
 */
export const projectMetadataHints = {
  notOrchestrator: (agentId: string, role: string | undefined, required: string): string[] => [
    reDeclareRole(agentId, role, required),
    "a project metadata write is orchestrator work: project-meta --set/--unset requires it, while project-meta with neither only reads the map and needs no role",
    "an agent already exercising a TDD role should hand the write to its orchestrator rather than re-declaring its own role",
  ],
};

/**
 * A project's goals: the refusals of a goals write and read, each with the
 * client command that fixes it. Reading needs no role; registering, changing
 * and withdrawing are an orchestrator's.
 */
export const goalHints = {
  notOrchestrator: (agentId: string, role: string | undefined, required: string): string[] => [
    reDeclareRole(agentId, role, required),
    `a goal's registration, change and withdrawal are orchestrator work: goal --id <goal> --promise "<words>" --agent <orchestrator> requires it, while goal alone only reads and needs no role`,
    "an agent already exercising a TDD role should hand the write to its orchestrator rather than re-declaring its own role",
  ],
  /** A write refused by a field: the command that writes a goal, and the read of what stands. */
  input: [
    `goal --id <goal> --promise "<words>" --agent <orchestrator> — a promise is one line of 1 to 200 characters, what belongs under it one line of 1 to 400, and a goal's id the word its CRs name`,
    "goal — the project's goals as they stand, and the ones its CRs name that nobody registered",
  ],
  /** A goal the project never registered: withdrawn, or read when no CR names it either. */
  unknownGoal: (id: string): string[] => [
    `goal ${shellOption("--id", id)} --promise "<words>" --agent <orchestrator> — register it first`,
    "goal — the project's goals as they stand, and the ones its CRs name that nobody registered",
  ],
};

/**
 * CR-CRU-098 §S2/AC5 — the `next` pointer's state-derived `help[]`, authored
 * by the server beside the answer it rides (`src/next.ts`). Ported VERBATIM
 * from the client's `_next_start_help`, `_hold_help` and `_drained_help`: the
 * strings are byte-identical, so the move each decision hands back does not
 * change with the side that computes it. Each builder takes only the facts it
 * reads, so the resolver's own trigger type satisfies it structurally.
 */
type HeldBy =
  | { kind: "in-flight"; cr: string }
  | { kind: "dead-dependency"; cr: string; state: string; by?: string }
  | { kind: "dependency"; blockedBy: ReadonlyArray<{ cr: string }> }
  | { kind: "unknown-dependency"; cr: string };

export const nextHints = {
  /** NEXT — the concrete call that STARTS this cr, carrying its own wave. */
  start: (cr: string, wave: string | undefined): string[] => {
    let step =
      `plan-file ${shellOption("--cr", cr)} --title "<brief>" ` +
      `--cycle "<c1>" --cycle-kind <k1> ` +
      `--cycle "<c2>" --cycle-kind <k2> --agent <agentId>`;
    if (wave) step += ` ${shellOption("--wave", wave)}`;
    return [step, "status"];
  },
  /** HOLD — the move that clears the NAMED trigger, then `next` again. */
  hold: (trigger: HeldBy): string[] => {
    let steps: string[];
    if (trigger.kind === "in-flight") {
      steps = [
        `cr-close ${shellOption("--cr", trigger.cr)} --commit <sha> --agent <agentId> — ` +
          `${trigger.cr} occupies the lane and holds everything behind it`,
      ];
    } else if (trigger.kind === "dead-dependency") {
      const target = trigger.by ? `at ${trigger.by}` : "off it";
      steps = [
        `cr-depends --cr <cr> --on <a,b,c> --agent <agentId> — re-point the dependsOn ${target}: ` +
          `${trigger.cr} is ${trigger.state}, so waiting will never clear this`,
        `wave-sequence --release <v> --wave <n> --crs <a,b,c> --agent <agentId> — ` +
          `re-sequence the wave if the re-pointed set changes its order`,
      ];
    } else if (trigger.kind === "unknown-dependency") {
      steps = [
        `cr-plan ${shellOption("--cr", trigger.cr)} --release <v> --wave <n> ` +
          `--title <brief> --agent <agentId> — the queue does not ` +
          `hold ${trigger.cr}`,
      ];
    } else {
      steps = trigger.blockedBy.map((row) => `cr-close ${shellOption("--cr", row.cr)} --commit <sha> --agent <agentId>`);
    }
    steps.push("next");
    return steps;
  },
  /**
   * DRAINED — the move that would REFILL the lane. `dead` is the rows the
   * answer's container declared dead (named on `wave-complete`); `nextWave`
   * is the label published after a finished wave, verbatim, or absent.
   */
  drained: (
    reason: string,
    dead: ReadonlyArray<{ cr: string; state: string; by?: string }>,
    nextWave?: string,
  ): string[] => {
    const sequence = "wave-sequence --release <v> --wave <n> --crs <a,b,c> --agent <agentId>";
    if (reason === "no-roadmap") {
      return [
        "release-propose --label <v> --agent <agentId>",
        "cr-plan --cr <id> --release <v> --wave <n> --title <brief> --agent <agentId>",
        sequence,
      ];
    }
    if (reason === "awaiting-assignment") return [`${sequence} --track <n>`];
    const steps: string[] = [];
    if (dead.length > 0) {
      steps.push(
        "the lane's remaining entries are declared dead: " +
          dead.map(({ cr, state, by }) => (by ? `${cr} (${state} by ${by})` : `${cr} (${state})`)).join(", "),
      );
    }
    steps.push("cr-plan --cr <id> --release <v> --wave <n> --title <brief> --agent <agentId>");
    const opens = nextWave ? shellOption("--wave", nextWave) : "--wave <n>";
    steps.push(`wave-sequence --release <v> ${opens} --crs <a,b,c> --agent <agentId>`);
    return steps;
  },
  /** The multi-track refusal — names the live lanes, never picks one. */
  needsTrack: (tracks: readonly string[]): string[] => [
    `next --track <n> — the live lanes are ${tracks.join(", ")}`,
  ],
};

/**
 * CR-CRU-165 §S1/§S2/§S2b — the plan-change refusals. A filed plan grows
 * unrecorded only by a FIX cycle after a done VERIFY; every other change
 * (insert-before, rename, non-fix append, skip) and every abort is the
 * exception for a spec change the user approved mid-implementation, and
 * carries reason, cause and specRef.
 */
export const planChangeHints = {
  /** A plan change asked for by a caller that is not ORCHESTRATOR. */
  notOrchestrator: (agentId: string, role: string | undefined, required: string): string[] => [
    reDeclareRole(agentId, role, required),
    "a plan change (cycle-skip, insert-before, rename, non-fix append) is orchestrator work and is exceptional: it records a failure of the spec or of its gap analysis",
    "an agent already exercising a TDD role should hand the change to its orchestrator rather than re-declaring its own role",
  ],
  /** A plan change, or an abort, sent without its record. */
  recordRequired: [
    "send reason (why the filed plan changes), cause (spec-design | gap-analysis) and specRef (the spec commit or § that changed)",
    "a plan grows only by FIX cycles: POST …/plans/<planId>/cycles {label, kind: \"fix\"} after a done VERIFY needs nothing more",
    "any other change is exceptional — use it only for a spec change the user approved mid-implementation; it is recorded as a process failure",
  ],
  /** An abort sent without its record. */
  abortRecordRequired: [
    "send reason (why the plan no longer fits), cause (spec-design | gap-analysis) and specRef (the spec commit or § that changed) beside {userApproved: true}",
    "an abort is a re-plan: its pending cycles are skipped and show the abort's reason; re-file the CR's plan afterwards",
  ],
  /** A record whose cause is outside the two the rule names. */
  invalidCause: [
    "cause must be one of: spec-design | gap-analysis — the part of the process the change shows fell short",
  ],
  /** An unrecorded FIX append before the plan's VERIFY cycle is done. */
  verifyNotDone: [
    "a FIX cycle follows a done VERIFY whose findings need fixes — finish the plan's VERIFY cycle first",
    "GET …/plans?cr=<cr> — inspect the plan's VERIFY cycle and its status",
  ],
  /** A skip aimed at a cycle a run was filed against. */
  runFiled: (cycleId: number): string[] => [
    `a run is filed against cycle ${cycleId}, so it is not a planned cycle that never ran — end it done or failed instead`,
  ],
  /** A skip that would leave the plan with no cycle that is not skipped. */
  lastUnskipped: (planId: number): string[] => [
    `plan ${planId} must keep at least one cycle that is not skipped`,
    `if the whole plan no longer fits the spec, abort it: POST …/plans/${planId}/abort {userApproved: true, reason, cause, specRef} — present the abort to the user first`,
  ],
};
