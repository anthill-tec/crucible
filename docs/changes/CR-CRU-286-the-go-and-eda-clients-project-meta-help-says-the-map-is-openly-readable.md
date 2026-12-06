# CR-CRU-286 — the go and eda clients' project-meta help says the map is openly readable

**Status:** COMPLETED (shipped 2026-12-03 on develop) · filed from CR-CRU-247's cycle 1 (RED) by the user's standing rule, 2026-12-01 · revised after
gap analysis and the user's rulings, 2026-12-03
**Type:** fix
**Priority:** medium. A user of the go or eda client is not told that the metadata map is readable by anything that
reaches the board, so a secret could be written into it.
**Depends on:** CR-CRU-247 (shipped; it left go and eda out of the readability test pending this CR)
**Labels:** clients, go, eda, help
**Design reference:** CR-CRU-247 `:143-156`; this CR's gap analysis (`test-reports/work/reports/cr286-gap-report.md`);
the shared implementation in `clients/_crucible_project.py`

## Context

`project-meta` reads and writes a project's metadata map, which the board stores and serves to anything that reaches
it. Five clients warn about this in the verb's help:

> "A project's metadata map (a copy of its .env facts). **Readable by anything that reaches the board: non-secret
> facts only.** No flags reads it; --set KEY=VALUE / --unset KEY write it (requires --agent); --format json writes one
> JSON object."

go (`go-crucible.py:1989-1991`) and eda (`eda-crucible.py:4193-4195`) say only "A project's metadata map. No flags
reads it; --set KEY=VALUE / --unset KEY write it (requires --agent)." That warning is the only place the user learns
that what they write is openly readable. A user told merely that the map holds "a project's metadata" may reasonably
put a token in it.

The five repeat the sentence as five separate literals, so nothing stops a client from drifting, and two did. The gap
analysis walked every built parser and compared each verb shared by all seven clients. It found the same kind of
help-only omission in go and eda on three more verbs; every flag these helps name exists in both clients.

| verb help | the five say | go and eda omit |
|---|---|---|
| `project-meta` | the text above | "(a copy of its .env facts)", the readability sentence, the `--format json` clause |
| `project-meta --agent` | "Registered agent id — required only for a write (--set/--unset), which posts as a live registered ORCHESTRATOR caller; a read (no --set/--unset) needs none. An unregistered id is refused by the server (409)." | everything after "(--set/--unset)" |
| `history` | "A project's releases, their states, waves, gate runs and verification (GET …/history) as a TOON-AXI table; --release \<label\> lists that release's gate runs. Read-only; --format json writes one JSON object." | the route, the `--release` clause, the `--format json` clause |
| `landings` | "The closed plans and the merge commit each recorded — for programs such as the release ceremony (GET …/plans?status=closed). Read-only; --format json writes one JSON object." | the use, the route, the `--format json` clause |
| `queue` | "Read the registered CR queue (GET …/queue) plus the cr-merged milestone ids as a TOON-AXI table. Read-only; --format json writes one JSON object." | the route, the `--format json` clause |

Not drift, and out of scope:

- eda's tier verbs' `--cycle` help: it is the filing help, deliberately, because an eda run opens no gated identity.
- go's `bdd` and `module` help: they describe go's build-tag declaration.
- `plan-file --agent`'s "(the free-text --orchestrator label is retired)": go and eda never had that flag.
- The `cmd_status` docstrings, which are not user-facing.

The test that should catch the project-meta gap, `Ac7ProjectMetaHelpTest`, reads the help by parsing client source
(`_project_meta_help_text`, `ast.parse`). It only finds a help given as a string literal, and it exempts go and eda.
CR-CRU-247 recorded that removing that exemption needs a printed-help test.

The `project-meta` behaviour contract (`ProjectMetaContractTests`: one GET for a read, one PATCH for a write, the
refusals) runs for the five only. go and eda delegate to the same shared `cmd_project_meta`, but no test drives the verb
through them.

## User rulings (2026-12-03)

- **R1:** one shared help text per verb, composed by all seven clients, rather than the literal copied into two more
  clients.
- **R2:** scope covers `project-meta` (the verb and its `--agent`) and also `history`, `landings` and `queue`.
- **R3:** the readability test reads each client's built parser, as `--help` prints it, over every client the fleet
  table yields. The source reader and the go/eda exemption are deleted.
- **R4:** go and eda join the `project-meta` behaviour contract.

## Specification

### §S1 — one shared project-meta help

`clients/_crucible_project.py` defines the `project-meta` verb help and its `--agent` help, each once, beside
`add_project_meta_args`. Each text is the five's current text, word for word (the table above). All seven clients pass
these shared texts to `add_parser("project-meta", help=…)` and to their `--agent` argument; no client keeps a literal of
either.

### §S2 — one shared help each for history, landings and queue

`clients/_crucible_axi.py` defines the `history`, `landings` and `queue` verb helps, each once, beside the verb it
describes (`cmd_history`, `cmd_landings`, `cmd_queue`). Each text is the five's current text, word for word. All seven
clients pass them to `add_parser`; no client keeps its own literal. This adds a few lines to `_crucible_axi.py`, which
is already over CR-CRU-261's 9,120-line ceiling; that growth is recorded against the existing debt, not solved here.

### §S3 — the help is tested as it is printed

A test reads each client's help from its real parser, as `--help` renders it, through the existing parser-capture
helpers (`tests/client/every_clients_help_says_regression_coverage_is_opt_in_helpers.py`). It covers every client
`client_files()` yields, with no exemption. For each of the five verb helps and the `project-meta --agent` help, every
client's help equals the shared text. The `project-meta` help also states the readability rule ("reaches the board",
"non-secret"). `_project_meta_help_text` and its `ast` reading are deleted, and so are the go/eda exemption
(`_NO_READABILITY_RULE`, `READABILITY_RULE_CLIENTS`) and any import left unused by those deletions.

### §S4 — go and eda run the project-meta contract

The `project-meta` contract classes gain go and eda, driven exactly as the five are: a read issues one GET and no
PATCH; a write issues one PATCH carrying `agentId`, `set` and `unset`; a malformed `--set` is refused by parsing before
any request; a refused or failed request is `ok:false` with a non-zero exit; `--format json` writes one object.

## Acceptance criteria

- [ ] **AC1 — go and eda warn that the map is openly readable.** `go-crucible.py project-meta --help` and
  `eda-crucible.py project-meta --help` state "Readable by anything that reaches the board: non-secret facts only" and
  the `--format json` clause, in the same text as the other five.
- [ ] **AC2 — one project-meta help for all seven.** Every client's `project-meta` help and `project-meta --agent` help
  equal the shared texts defined once in `_crucible_project.py`. go's and eda's `--agent` help says a read needs no
  agent and an unregistered id is refused (409).
- [ ] **AC3 — one history, landings and queue help for all seven.** Every client's `history`, `landings` and `queue`
  help equals the shared text defined once in `_crucible_axi.py`. go's and eda's now name `--format json`, and
  `history` names `--release <label>`.
- [ ] **AC4 — the five are unchanged.** bun, python, rust, mvn and arduino render exactly the help text they render
  today for all five helps.
- [ ] **AC5 — the help test reads the printed help.** The readability check runs against each client's built parser,
  over every client the fleet table yields, with no exemption. The source reader `_project_meta_help_text` and the
  go/eda exemption are gone.
- [ ] **AC6 — go and eda run the project-meta contract.** The read, write, malformed-`--set`, refusal and
  `--format json` contract tests run for go and eda and pass.
- [ ] **AC7 — CHANGELOG.** The unreleased section records that go's and eda's `project-meta` help now warns that the
  map is openly readable and that the five help texts are shared.

## Estimated size

3 points. The shared texts and seven clients' wiring are about 1 point; the printed-help test and its deletions about
1; the go and eda contract classes and their runs about 1.

## Non-goals

- Changing what `project-meta`, `history`, `landings` or `queue` DO, or what the board stores.
- The help of any other verb, including the out-of-scope differences listed above.
- `_crucible_axi.py`'s size against its ceiling.
- The board's own hint (`src/hints.ts:173`), which already states the rule.
- CR-CRU-247's list widening and CR-CRU-287's source-reading census replacements.

## Close-out (2026-12-03)

Plan 299. The orchestrator's gap analysis (`test-reports/work/reports/cr286-gap-report.md`) walked every built parser
and compared each of the 42 verbs all seven clients share. It found that go and eda leave material out of the
`project-meta` and `--agent` helps and out of the `history`, `landings` and `queue` helps. The user ruled R1–R4.

- **Cycle 1131 (red-green):**
  - The first RED agent was refused registration because the cycle had not been activated after `plan-file`; a fresh
    agent ran once it was.
  - RED `04d1f4a0`: a new unit test pins the five texts for all seven clients and requires each to be the shared
    name. The readability test reads real parsers. go and eda join the contract, as guards that pass from the start.
  - GREEN `0b98ac51`: five shared texts; all seven clients compose them (net −80 lines; `_crucible_axi.py` +17, to
    9,238). CHANGELOG `a1f26a7e`.
- **Cycle 1132, VERIFY:** APPROVE, AC1–AC7 met, unit 4,351/0 and integration 6,979/0. Comparing the parsers built
  from develop and from HEAD showed the five older clients' help is byte-identical. Findings: S1, N1 and N2.
- **Cycle 1133, FIX (all three picked by the user):** `3b144ea2`. The test helpers gained one by-path parser capture
  that both new tests use. The duplicate integration readability test is deleted; the unit test covers AC5 for all
  seven clients. Two docstrings now say every client.
- **Pre-merge gate (cycle 1133):** 16,696 passed and 0 failed, in 27m59s (bun 5,373, python unit 4,351, python
  integration 6,972), with no warnings.
