# Crucible Server — Runbook

Operating guide for the Crucible server (`src/server.ts`).

The server is a **Bun** program — Bun is its runtime, and `crucible-axi install`
guarantees it (detecting Bun, or bootstrapping it and verifying `bun --version`,
failing the install outright if it cannot). There is no node launcher.

## Start

```sh
# the provisioned server, in the foreground (Ctrl-C stops it)
crucible-axi serve

# or directly from a checkout
bun run src/server.ts
# or
bun run start
```

`crucible-axi serve` runs the server the `crucible-axi install` [server] stage
provisioned, launched by ABSOLUTE path (`$BUN_INSTALL/bin/crucible-server`, or
the version-pinned package through the resolved absolute Bun when that bin is
missing) — never a bare token, so it also works under a minimal `PATH`. It
blocks for the life of the run and exits with the server's own exit code. If
neither the provisioned bin nor a usable Bun can be resolved it prints the
remedy to stderr and exits 1 rather than half-starting.

On boot the server logs its listen URL, e.g.:

```
[crucible] listening on http://localhost:3849
```

## Stop

The server installs graceful signal handlers. Send `SIGINT` (Ctrl-C) or
`SIGTERM` to stop it — on either signal it **checkpoints every active cycle's
timer across all plans/projects** before exiting, so an orderly shutdown never
loses in-flight epoch state:

```sh
# Ctrl-C in the foreground, or:
kill -TERM <pid>
```

Only a hard power cut (no signal) falls back to the read-cadence tolerance; a
clean `stop` is always preferred.

## Database path

Crucible is a single machine-wide server serving every project, so its SQLite
database is machine-scoped, not project-scoped. The path is resolved on boot in
this order — **first match wins**:

1. an **explicit** path passed to `startServer` (`opts.dbPath`); the test suite
   passes `:memory:` here for an ephemeral, non-persistent store;
2. the **`CRUCIBLE_DB`** environment variable, when set — an absolute or
   relative file path to use verbatim;
3. an **already-existing `./data/crucible.db`** under the process working
   directory — *adopted only, never created*. This is the compatibility rule
   that keeps an existing repo-local database working with no migration step;
   if no such file is present, nothing is created there and resolution falls
   through;
4. **`$XDG_DATA_HOME/crucible/crucible.db`**, falling back to
   **`~/.local/share/crucible/crucible.db`** when `XDG_DATA_HOME` is unset.

The parent directory of the resolved path is created automatically on boot
(`mkdirSync(..., { recursive: true })`), except for `:memory:`.

## Corrupt database recovery

Boot must never fail because of a bad db file. **One deliberate exception**
(CR-CRU-071): a store from a NEWER Crucible is refused rather than
quarantined — see Schema versions and migration. Quarantining a readable,
newer database would rename live data aside and boot empty, so that case
exits non-zero and touches nothing. On start the server opens the
store defensively (`Store.open`): it opens the db and forces a trivial probe
query (`PRAGMA schema_version`) to surface a corruption error that `bun:sqlite`
might otherwise defer past open.

If that probe throws — a truncated, malformed, or otherwise unreadable SQLite
file — the server does **not** crash. It:

1. renames the bad file aside to **`<path>.corrupt-<epoch>`** (e.g.
   `~/.local/share/crucible/crucible.db.corrupt-1737600000000`, where `<epoch>` is the
   `Date.now()` millisecond timestamp), preserving it for later inspection;
2. logs a `[crucible] CORRUPT DATABASE …` line to stderr naming both paths and
   the underlying error; and
3. opens a **fresh, empty** db at the original path and continues booting.

Recovery is therefore automatic — the service comes up clean. Historical data
in the moved-aside `*.corrupt-*` file is not auto-recovered; keep or forensically
inspect it as needed, then delete it once you no longer need it.

## Limits

Every bound Crucible enforces is **configuration** — a `[limits.<name>]` table
in a `crucible.toml`, read at the point of use — never a constant compiled into
a source file. The limits are split across **two files**, because a limit is
owned by the process that **enforces** it. The server resolves its own store
and may be installed anywhere, while a client resolves a project directory and
then posts over HTTP. Neither process reads the other's file, and editing one
never changes the other.

Every limit's table carries four fields of documentation — `description`,
`recommended`, `min` and `max` — and, only where you set one, your own `value`.
The two tables below are that documentation, reproduced from the shipped files
themselves.

### The server's limits — beside the server's own database

The server reads the `crucible.toml` in the directory of the database it
resolved on boot (see "Database path" above). With the store at
`~/.local/share/crucible/crucible.db` the file is
`~/.local/share/crucible/crucible.toml`, and `GET /api/health` names the store
this process opened, which is how you confirm the directory before editing.

**You do not have to create it.** When the installer provisions the server on
this machine it lays that operator-editable file down for you, and the
`[manifest]` row of the install output names the path it wrote — or, when no
server is provisioned here, states that it wrote nothing and why. An operator
who reads the install output therefore knows which file to edit without
guessing.

When the board runs on another machine, that file lives on THAT machine — these
seven limits cannot be set from a project checkout, and an install here writes
nothing for a board over there. The distribution's own copy,
`src/crucible.toml`, is package data replaced wholesale on upgrade and is
**not** the file you edit.

Every recommendation below is the value the server ran at before its limits
became configuration, except `raw_output_chars`: a run's captured output used
to be stored whole, so a server with no operator file now caps it at
`2000000` characters; `telemetry_retention`, which bounds session state and
spend reports no earlier server kept; and `store_lock_wait_ms`: a write that
met a store another process held used to fail at once. `GET /api/health` advertises the `ingest_body_bytes`
it runs at under `limits`, so a client can refuse an oversized body before
sending it.

| Limit | Description | Recommended | Min | Max |
|---|---|---|---|---|
| `run_abandon_ms` | Milliseconds an OPEN run may live before the sweep settles it as `abandoned`. Raise it when a legitimate suite runs longer than the deadline; lower it to clear ghost runs off the board sooner. | `1800000` (30 minutes) | `60000` (1 minute) | `86400000` (24 hours) |
| `project_inactive_ms` | Milliseconds of silence after which a project with no live agent reads INACTIVE on the board's project list. Raise it to keep occasional projects visible; lower it to retire finished ones from the default view sooner. | `3600000` (1 hour) | `300000` (5 minutes) | `2592000000` (30 days) |
| `retention` | Events kept per project for projects that declare no `retention` of their own. NOTE the documented exception: with NO crucible.toml at all there is NO cap and the boot banner names the uncapped projects — this number applies only once the table exists. | `5000` | `10` | `1000000` |
| `ingest_body_bytes` | Bytes of request body the server reads on an ingest route, and the most a run's test stream may hold — a stream's total. A larger body is drained and refused with a JSON 413 naming this limit, and a batch that would take a stream past it is refused the same way. Raise it when a project's reports, captured output or streams legitimately exceed it; lower it to refuse oversized ingests sooner. | `134217728` (128 MiB, Bun's default the server ran at before) | `1048576` (1 MiB) | `1073741824` (1 GiB) |
| `raw_output_chars` | Characters of captured runner output a run stores; longer output keeps its first and last halves around a line naming how much was cut. Raise it to keep more of long logs; lower it to save store space. | `2000000` | `10000` | `50000000` |
| `telemetry_retention` | Session state and spend reports kept per project, across all its sessions; past it the oldest go. The sessions themselves, with their latest state and spend totals, are records and are never evicted, and these reports never count against `retention`. Raise it to keep a longer history of how sessions progressed; lower it to save store space. | `50000` (some weeks of a busy project's reports) | `100` | `10000000` |
| `store_lock_wait_ms` | Milliseconds a write waits for the store while another process holds it, before it is refused. A report that meets a moment's lock is answered as if nothing had happened; a lock held longer is answered `503` with `Retry-After` in whole seconds and `{"ok":false,"error":…}` saying that the board was busy and to send it again, and nothing is stored. While a write waits, the whole board waits with it: every other request, reads and the live stream included, pauses until the lock goes or the wait runs out. Raise it when another process holds the store longer, knowing the board pauses that long; lower it to answer sooner. | `500` | `0` (no wait) | `10000` (10 seconds) |

### The project's limits — in the project directory

A client reads its configuration on every call, from the **first readable file**
of an ordered chain. These limits bound what a client PRINTS, or how long it
waits, so they belong to the machine running the client: on a fleet whose board
is on a different machine, widening a display width over there changes nothing.

1. **`<project directory>/crucible.toml`** — beside the `.env` the clients
   already read. FIRST, and it OVERRIDES everything below it. This is where you
   set a limit for one project.
2. **`<install dir>/crucible.toml`** — the operator-editable file the installer
   lays down (`~/.crucible/crucible.toml` by default). Set a limit here to move
   it for every project on this machine that does not override it. A client
   finds this path from its OWN location, not from the directory you happen to
   be standing in.
3. **`<install dir>/clients/crucible.toml`** — the distribution's own shipped
   declarations, laid down beside the client code as package data and replaced
   wholesale on upgrade. The last resort, and **not** a file you edit.

So with both a project file and an installed file present, the **project
directory's file decides**. There is no working-directory fallback: running a
client from an unrelated directory resolves the same configuration as running it
from anywhere else. When nothing readable is found, the client warns and names
every path it tried, in this order, then runs every limit at the value the build
recommends.

| Limit | Description | Recommended | Min | Max |
|---|---|---|---|---|
| `truncate_field_chars` | Visible characters of a long text field before the envelope cuts it and appends a size hint naming the true length; `--full` defeats it per call. | `200` | `20` | `4000` |
| `error_detail_chars` | Maximum characters of the warning detail reported for a run that produced NO report, so a starved runner's output cannot flood the envelope carrying its cause. | `500` | `100` | `20000` |
| `roadmap_list_rows` | Rows of a roadmap list emitted before it is truncated; `totalCount` always reports the TRUE total and `--full` emits the list whole. | `20` | `5` | `500` |
| `release_gate_wait_ms` | The total time `release-gate` waits on its no-mistakes run before it answers outcome `running`, leaving the run going for the next `release-gate` to reattach. | `7200000` (2 hours) | `60000` (1 minute) | `86400000` (24 hours) |

### Changing a limit

Add a `value = …` line to that limit's table in the file that owns it. Nothing
needs restarting — both sides re-read their file at the point of use, so an
edit takes effect on the next call and on the next sweep.

```toml
[limits.roadmap_list_rows]
# the four documented fields, exactly as shipped — left alone
value = 40
```

**Never edit `description`, `recommended`, `min` or `max`.** Those four are
documentation — the record of what we ship and stand behind — and overwriting
`recommended` in place destroys, in the very file you are reading, the means of
telling our number from yours after the next upgrade. Your `value` sits beside
them, and the range beside it is the range that is enforced.

**A refused value is not clamped.** A `value` outside the `[min, max]` declared
beside it is refused at resolution and disclosed — naming the limit, your
value, the range it crossed and the recommendation — and the limit runs at its
`recommended` until the file is corrected:

```
[crucible] WARNING: /srv/crucible/crucible.toml sets `run_abandon_ms` to 30000, outside the range [60000, 86400000] declared beside it — the value is REFUSED, not clamped, so `run_abandon_ms` runs at its recommended 1800000 until the file is corrected.
```

An absent or unparseable file is not an error either. Every limit then runs at
its `recommended`, and the server says so at boot, naming the file it could not
read.

**Two of the floors are not round numbers.** `project_inactive_ms` may not go
beneath the agent tombstone horizon the board already keeps (`DEFAULT_LIVENESS`,
`300000` ms) — a shorter window would report a project inactive while its own
agents still read live, a verdict the board cannot honour. `error_detail_chars`
may not go beneath the length of the warning prefix it bounds, because that
prefix is composed first and is never truncated, so `100` is the floor that
leaves the prefix intact with room for a fragment of the cause.

### `--full`

`--full` defeats the two display widths for one invocation — a call carrying it
prints a `truncate_field_chars` field whole and emits every row a
`roadmap_list_rows` list would otherwise have cut. A truncated list reports the
true total in `totalCount` either way. `--full` never reaches
`error_detail_chars`, which is composed at warning time and takes no `full`
argument at all.

### Retired environment variables

Three environment variables once overrode limits from the environment. They are
gone — nothing reads them, and exporting one changes nothing:

- `$CRUCIBLE_DEFAULT_RETENTION` is RETIRED and no longer read; declare a
  `[limits.retention]` table in the server's file instead.
- `$CRUCIBLE_RUN_ABANDON_MS` is RETIRED and no longer read; set a `value` in
  the `[limits.run_abandon_ms]` table instead.
- `$CRUCIBLE_PROJECT_INACTIVE_MS` is RETIRED and no longer read; set a `value`
  in the `[limits.project_inactive_ms]` table instead.

Four more carried the **connection** — the server's listener and the clients'
board. They are gone for the same reason and one sharper: a limit left to its
default behaves as documented, whereas a forgotten connection export used to
fail *silently*, landing a run on the packaged default port, which on a machine
carrying a production instance was the production board:

- `$CRUCIBLE_PORT` is RETIRED and no longer read; declare `port` in the
  `[server]` table of the server's own file instead.
- `$CRUCIBLE_HOST` is RETIRED and no longer read; declare `host` in that same
  `[server]` table instead.
- `$CRUCIBLE_URL` is RETIRED and no longer read; declare `url` in the
  `[client]` table of the project's own `crucible.toml` instead.
- `$CRUCIBLE_BASE` is RETIRED and no longer read; it was the second spelling
  of the same board and it is replaced by the same `[client] url`.

`CRUCIBLE_DB` and `CRUCIBLE_PROJECT_KEY` are untouched and still read — they
answer *where am I* and *who am I*, and must be answerable **before** any
configuration file can be found, because finding the file is what they decide.
See "Environment variables" below.

## Retention

Retention is the only limit with **two layers**, and the only one a project can
set for itself.

**What it governs.** Retention caps a project's disposable events — `test`,
`compile` and `lifecycle` — and nothing else. A `gate` and a `milestone` are
RECORDS rather than telemetry, each living in a table of its own that retention
cannot reach, so no cap ever evicts one.

**Enforcement.** On ingest, when a project's disposable-event count exceeds its
cap, the oldest of them (ordered by timestamp, then insertion order) are pruned
back to the cap, transactionally, so a crash can never leave an event both
folded and re-foldable. A `test` or `compile` event folds into its daily
test-run rollup *before* deletion, so what it contributed to that day's totals
survives pruning, while a `lifecycle` event contributes nothing to a rollup and
is simply pruned. Rollups and active-cycle state are untouched.

**Lint records count like compile records.** A lint run is filed as a
`compile` event marked with its linter, so lint records count toward the
retention cap, fold into the daily rollup and count in a release's run count
exactly as compile records do. Nothing about retention changes for them.

**A run's coverage files go with the run.** A green run filed with a coverage
report keeps the report's files with it, one row per file, and retention
removes them with the run, as it removes the run's tree. Nothing caps the
files of one run: a project of thousands of files stores that many rows per
coverage run, for as long as retention holds the run. The ingest answer names
only the first 10 files of the run, and the board's file table opens on the
first 50; both state the run's whole file count.

**Only the files inside the run's tree are kept.** A coverage file whose name
climbs out of the run's tree, a relative name such as `../../tmp/x/c.mjs`
that starts with `..` once each `<name>/..` pair is cancelled, is not kept.
The run's `lines` and `functions` totals are the sums the report states, less
the counters of the files left out. A name that starts with `/` or a drive
letter is kept, since the board does not know the project's root. A report
whose every file lies outside the run's tree keeps no coverage, and the ingest
answers one `coverage-dropped` warning.

**A client reads them back.** A run that kept coverage states a `coverage`
block in its client's envelope: its lines and functions percents, its file
count and its 10 least covered files. `run <event-id> --files <n>|all` lists a
stored run's files in the same block: the `n` least covered, 10 by default, or
every file with `all`. A gate composed of several runs states each run's block
as a row of `coverageRuns`, under the run's suite and stack.

**Precedence.** A project's own `retention` overrides the `[limits.retention]`
value in the server's file, and it does so for that project alone. Set it with
a PATCH on the project:

```sh
curl -fsSL -X PATCH http://127.0.0.1:3849/api/v2/projects/<key> \
  -H 'content-type: application/json' -d '{"retention": 5000}'
```

`0` is a declared cap of zero, not an absent one, and still wins over the
file's value. Clearing a project's own cap by sending `null` makes that project
fall back to the `[limits.retention]` value in the file rather than to zero.

**With nothing configured anywhere, there is no cap at all.** When the server's
file declares no `[limits.retention]` table — or is absent, or does not
parse — and a project declares no `retention` of its own, nothing is evicted.
The server discloses that at boot rather than growing quietly, naming the
uncapped projects:

```
[crucible] WARNING: event retention is UNBOUNDED for 2 project(s) (alpha, beta) — neither a per-project `retention` nor a `[limits.retention]` table in /srv/crucible/crucible.toml resolves a cap, so compile, lifecycle, test events are never evicted and the store grows without limit. Declare `[limits.retention]` in /srv/crucible/crucible.toml to bound every project, or configure `retention` on each project named above.
```

Once that table exists its value is the cap for every project that declares
none, which is what the `retention` row above means by the number applying only
once the table exists.

## Time zone

The board prints every date and clock on its pages in one time zone, set by
`time_zone` in the `[server]` table of the board's own `crucible.toml` (the file
beside its database, described under "Limits" above). It takes an IANA time
zone name, and applies to every project on the board:

```toml
[server]
time_zone = "Asia/Kolkata"
```

The setting is unset by default, and an unset board reads UTC.

What it changes: the day and the clock the pages print for an instant — a
release's ship, its start, a run's or a decision's time, the forecast's P50 and
P80 — and the days the burndown's axis is drawn on. A browser in another zone
still reads the board's zone.

What it also changes: the days and weeks the analytics group points by are the
zone's — the Velocity card's week, its days and weeks, a release's pace and the
days it counts — and so are the pace needed and the forecast, which rest on
them. A week runs Monday to Sunday in the zone.

What it does not change: every time the API answers is UTC, and times are
stored and computed in UTC. A declared target is a calendar date and reads the
same day in every zone. The coverage trend's days stay UTC days.

The server reads the setting on every request, so a change takes effect without
a restart. A page already open picks it up the next time it reads the board's
health; reloading the page always does.

A value that is no time zone — a misspelt name, an empty string, a number — is
refused. The board still starts, reads UTC, and prints one boot line naming the
file and the value:

```text
[crucible] WARNING: /srv/crucible/crucible.toml sets `time_zone` to "Not/A_Zone", which is no IANA time zone — the value is REFUSED, so the board reads UTC until the file is corrected.
```

`GET /api/health` answers the zone the board reads as `timeZone`.

## Health

```sh
curl -fsSL http://127.0.0.1:3849/api/health
# → {"ok":true,"status":"healthy","version":"…","uptime_s":…,
#    "store":{"path":"…","rule":"…","schemaVersion":26,"migration":null},
#    "counts":{…},"timeZone":"UTC"}
```

`GET /api/health` and `GET /api/v2/health` return the same payload (version,
uptime, counts of projects/agents/events, the resolved `store`, and the board's
`timeZone`). Poll it after start to confirm the server is up.

`store` names the database this process actually opened and **which rule chose
it** — `explicit`, `CRUCIBLE_DB`, `cwd-data`, or `user-data` (CR-CRU-068). The
same line is logged at startup beside the listen banner. Because rule
`cwd-data` is CWD-relative, the same binary opens different stores depending on
where it was launched: check this field first whenever data looks missing, and
compare it across instances before assuming anything was lost.

## Reading what a cycle recorded

```sh
curl -fsSL 'http://127.0.0.1:3849/api/v2/events?project=<key>&cycleId=<id>'
# → {"ok":true,"events":[{"id":"…","kind":"test",…}],"cycle":{"id":…,…}}
```

`GET /api/v2/events?project=<key>&cycleId=<id>` answers **what one cycle
recorded** — that cycle's linked runs, newest first, plus the cycle's declared
boundary as `cycle`. Without `cycleId` the same route serves the recent-N feed
for the whole project (`&limit=<n>`), which is a different question: use
`cycleId` whenever you are checking whether a particular agent filed.

Every ingest reply carries this call in its `help[]` beside the `event` id it
returns, and `GET /api/v2` lists it too — so the id a filer quotes can always
be read back through the API.

**Do not hand-query the database for this.** An ingested result is a row in
`events`; the `runs` table holds only the OPEN, in-flight row of a run started
via `POST /api/v2/runs/start` and not yet settled. Reading `runs` to find out
what an agent filed finds nothing and has already produced one false
accusation (CR-CRU-140).

## A release's CRs

The board derives the CRs a release shipped from its own records. Nobody types
the list. For a release `R`:

1. every CR assigned to `R` that was merged and closed: a closed plan with a
   merge commit. A CR is assigned to `R` when its queue entry names `R`, or
   when the queue's declaration journal ever declared it into `R` (`cr-plan
   --release R`), so clearing the live roadmap does not empty a shipped
   release. They come in queue order: by wave, numerically, then by position;
2. then every CR that a list stored on one of `R`'s records names and that has
   no merged plan anywhere, in its stored order. Only releases recorded before
   the board tracked plans store such a list (0.1.0's backfilled CRs, for
   example). A stored CR that does have a merged plan follows its own release.

A superseded or void CR assigned to `R` is never counted as shipped.

**`GET /api/v2/projects/<key>/releases`.** Each delivered record carries:

- `id`: the record's event id, the one `release-remove --id` names;
- `crs`: the derived list, always present, possibly `[]`. Every record of one
  label carries the same list;
- `superseded` and `void`: the assigned CRs with that status, each absent when
  empty;
- `storedCrs`: the record's own stored list, verbatim, only when its set
  differs from `crs`. It shows where an old snapshot and the board disagree.

The Roadmap reads `crs` from here.

**`GET /api/v2/projects/<key>/history`.** A shipped release's row holds the CRs
assigned to it, except superseded and void ones, plus the plan-less CRs of its
stored lists. Its completed CRs are the derived `crs`, and the rest count as
pending. A merged CR that no release holds is still placed by the timeline, and
counts as completed in the row it lands in. `release-notes` reads this route.

**`POST /api/v2/milestones`, type `release`.** The ship call carries what only
the ceremony knows: the tag commit, the ship date (`releasedAt`) and the
published `packages`. It closes the release `release-propose` declared. A `crs`
in the body is never stored. It is compared with the derived list, as sets,
after the write. When they differ, the answer is still `ok: true`, with a
warning and a `crsDiffer` field naming each side:

```json
{"ok": true, "changed": true, "event": "…",
 "warnings": [{"code": "crs-differ",
   "detail": "release 1.2.0: --crs differs from the board's list — only in the call: CR-9; only on the board: CR-4"}],
 "crsDiffer": {"onlyInCall": ["CR-9"], "onlyOnBoard": ["CR-4"]}}
```

An empty side reads `none`. A `crs` that matches, or no `crs`, answers no such
warning. A replay whose `crs` is smaller than a stored list is not refused: it
is the same cross-check.

**The ceremony's cross-check.** `release.sh finish` and `backfill-releases`
still pass the CR ids they find in the tag range as `milestone --crs`, but only
to compare with the board's list. The client relays a difference in its
envelope's `warnings` and on stderr as `milestone: warning — <detail>`, and
exits 0, because the release was recorded. Read a warning as a CR that was
assigned but merged outside the tag range, or merged without being assigned to
the release; fix the assignment with `cr-plan`, never by re-sending `--crs`.

## Correcting a recorded release

`milestone --type release --label <label> --repair-provenance --commit <sha>`
corrects one recorded release's ship date and packages in place: it writes the
`releasedAt` and `packages` it carries, and the release keeps its version, its
commit and its row. It never writes `crs`: a `crs` on a repair is only the
cross-check above, and a stored list stays as it is. An empty `packages` is no
answer, and leaves the whole record alone, its date included. The repair names
the release it corrects by `--commit`, the exact commit the board holds for that
label. A repair that matches no recorded release of the label (no `--commit`,
or one the label does not hold) is refused with HTTP 409 and nothing written.
The refusal lists the commits the label holds in `heldCommits`. The client
reports it as a refused repair (warning `repair-unmatched`, exit status 3), and
the release ceremony counts it as "REFUSED (nothing written)". Re-run naming one
of the held commits.

## Removing a stray release record

A label can gain a record it should never have had, such as a second `1.0.0`
record left by a mistaken call. A repair does not help here, because the record
is wrong as a whole. Remove it with `release-remove`, and only that record.
Of a label's shipped records, only a duplicate can be removed: the board refuses
a release's only shipped record. The label's proposal can be removed by its id.

1. `release-remove --label <label> --agent <id>` lists the label's records, each
   with its `kind`, and removes nothing. A `shipped` record carries its `id`,
   `commit`, `releasedAt`, `packages` and `timestamp`; the label's `proposal`
   carries its `id`, `targetAt`, `startedAt` and `startCommit` when held, and
   `timestamp`. Find the stray record by its commit and ship date. A failed read
   of either list refuses the verb.
2. Present the removal to the user. The record is gone for good: it leaves
   every read, and nothing can bring it back.
3. With the user's approval, run `release-remove --label <label> --id <id>
   --user-approved --agent <id>`. The envelope's `removed` names the record that
   was removed.

The removal is gated exactly as run deletion is, and both gates must be open:

- **The project's `allowRunDeletion` toggle.** It is off by default, and only a
  human turns it on, in the project manager's edit form. With it off the board
  refuses with HTTP 403, and an agent never turns it on itself.
- **`--user-approved`.** It states that the user approved this one removal.
  Without it the board refuses with HTTP 409. Never add it on your own
  initiative, and never to retry a refusal.

The client refuses an `--id` that is not one of the label's records before
anything is sent, and lists the label's ids in `help`. Use the verb for a wrong
record, never to rewrite a release that really shipped: correct a real
release's ship date or packages with `--repair-provenance` instead.

**`DELETE /api/v2/projects/<key>/releases/<id>`.** The route behind the verb.
Its body is `{userApproved: true, agentId}`. The checks run in this order, and
nothing is removed unless every one passes:

1. an unknown project is refused as on every other project route;
2. a project whose `allowRunDeletion` is not true answers 403, with the
   run-deletion help;
3. a body without `userApproved: true` answers 409, with the approval help;
4. an `<id>` that is not one of the project's release records (a delivered
   release or a proposal) answers 404, `no release record <id> in project
   <key>`. A run, a gate, another milestone type and another project's release
   are all refused this way. A proposal is removed by its `id`, and a later
   `release-propose` of the label records a fresh proposal with no start;
5. a shipped record that is the only shipped record of its label answers 409,
   `code: only-shipped-record`, and the client adds no retry command. A
   proposal and a record with no label are removed as usual.

On success it answers `{ok: true, removed: {id, version, commit, releasedAt,
packages, timestamp}}`, each field as `GET …/releases` gives it, and a field the
record lacks is absent.

## Starting a release

A release reads as started once its branch is cut, before anything is filed
under it. `scripts/release.sh start X.Y.Z` cuts the branch (`git flow release
start X.Y.Z`) and records the start, so a release cut by the driver needs no
separate call (see RELEASING.md, "Cutting a release"). To record a start by
hand, for a branch cut some other way or after a refused record:

```bash
release-start --label <label> [--commit <sha>] --agent <id>
```

`--commit` is the commit the branch was cut at, and defaults to the project's
`git rev-parse HEAD`. On success the envelope's `release` is the board's
`{label, startedAt, startCommit}`, and the verb exits 0. A refusal is relayed
`ok: false`, with the board's `error` and `help`, and exits 1.

The start is written on the release's own proposal record, as two payload
fields: `startedAt`, in epoch seconds, set by the board when the start arrives,
and `startCommit`, the commit given. It is never `commit`, which would read the
release as shipped: a started release stays a proposal. A re-proposal (a new
target) carries both fields onto the record it writes, and the ship keeps them.

**`POST /api/v2/projects/<key>/release-proposals/<label>/start`.** The route
behind the verb, with the body `{agentId, commit}`, from an orchestrator. It
answers, in this order:

1. a body with no `commit`, or an empty one: 400, `` `commit` is required —
   the commit the release's branch was cut at ``;
2. a label with a delivered record: 409, `release <label> has shipped; a
   shipped release does not start`;
3. a label with no live proposal: 404, `release <label> is not proposed;
   release-propose it first`, with `help` `["release-propose --label <label>
   --target <YYYY-MM-DD>"]`;
4. a release already started, with any commit: 200, `changed: false`, and the
   start already held;
5. the first start: 200, `{ok: true, changed: true, release: {label,
   startedAt, startCommit}}`.

Nothing is stored on a refusal or on a repeat.

**The reads.** `GET /api/v2/projects/<key>/release-proposals` (each proposal)
and `GET /api/v2/projects/<key>/history` (each release row) carry `startedAt`
and `startCommit` once the release has started. Both are absent on a release
never started. Each proposal also carries its `id`, the event id `DELETE
…/releases/<id>` removes it by.

### Gating the release branch

Once the release branch is cut, `release-gate` reviews the whole release with
no-mistakes, against the last release:

```bash
release-gate --release X.Y.Z --agent <id>
```

Crucible runs it for its own releases through its release driver, which calls
the repo's bun client, prints the gate's answer and exits with its code:

```bash
scripts/release.sh gate X.Y.Z --agent <id>
```

Run it on the release branch (`gitflow.prefix.release`, default `release/`,
then the label). The base is the git-flow production branch
(`gitflow.branch.master`, default `master`), which holds the last release.
It needs `no-mistakes` 1.106.1 or newer on `PATH` and a `no-mistakes` remote
(`no-mistakes init`). It is refused before anything runs (`ok: false`, exit 1,
no no-mistakes call) off the release branch, when origin's production tip does
not carry the newest release tag, and when either of those is missing.

The gate runs `no-mistakes axi run --base-branch <base> --skip push,pr,ci
--intent-file <file> --wait <w>s`, never with `--yes`, and drives the run until
it ends or needs the user. It never aborts the run.

**Where the running gate shows.** While `release-gate` drives the run, or the
run is parked for the user, the Workflow tab's Now shows the gate for the
release: the run id, branch, head, the step ladder as it changes, and each
answer given. While the run is parked, Now also lists its findings, each with
its id, severity, file, action and description. The list is read-only: the
answer is given in the harness, never on the board. Now clears when the run
ends: the gate seals every run that ends, `passed-with-override` included.
History shows the gate's record.

**What the gate answers itself.** At a parked gate holding only findings on
documentation (`*.md`, `docs/**` or `CHANGELOG*`), it has no-mistakes fix them.
It fixes again only when the last fix changed something. The gate never
approves.

**What it hands to the user.** The whole gate is handed over, with no fix sent,
when any finding at it is:

- marked `ask-user`, on a documentation file too;
- on any other file, or on no file;
- a review question (`question-<id>`);
- a documentation finding whose last fix changed nothing, or whose rounds after
  a fix cannot be read (`no-mistakes axi rounds`).

It is handed over too when the step is parked with no findings, and when the
gate lists fewer findings than its step counts in the run's `steps` table.

The gate then answers outcome `awaiting` (`ok: false`, exit 1). `findings` lists
every finding at the gate, `{id, severity, file, action, description}`. `gate`
carries what the parked gate says beyond its findings, as no-mistakes gave it:
its step, status, risk and note, which say why it stopped. `help` gives the
commands that answer it, with a fix that names no findings when the gate lists
none. The run stays parked, the record is
filed `running`, and nothing is brought home. Running `release-gate` again on the
parked run hands it over again and answers nothing.

**Answering.** Put the findings to the user in the harness, then give their
answer back through the client:

```bash
release-gate --release X.Y.Z --respond approve --agent <id>
release-gate --release X.Y.Z --respond skip --agent <id>
release-gate --release X.Y.Z --respond fix --findings <ids> --ignore <ids> --instructions "<text>" --agent <id>
release-gate --release X.Y.Z --answer <question-id> --text "<answer>" --agent <id>
```

- Each sends that one answer and drives the run on under the same rules, to the
  next handover or the end. It is recorded as a gate decision, as the gate's own
  fixes are. A `--respond` is recorded with its own action (`approve`, `fix` or
  `skip`); an `--answer` with action `answer`, the question's id in `findings`
  and the text in `instructions`.
- `--respond fix` names every finding at the gate in `--findings` or `--ignore`.
  At a gate that lists no findings, it names none.
- An open review question takes only `--answer`. With another question still
  open, the gate answers `awaiting` again.
- Neither starts a run: with no parked run they are refused. An answer
  no-mistakes refuses leaves the run parked, and the envelope carries
  no-mistakes' own error.

**What settles a finding.** A finding the user approves or skips does not stop
the release. no-mistakes ends a run `passed-with-override` when the `test` step
was approved past its findings. Such a run passes the gate only when the user's
approval at the `test` step is on record for that run: given in this call, or
recorded on the board as a gate decision by an earlier `release-gate` call.
The gate finds the run's decisions through one of the run's gate events on the
board, whose detail carries every decision recorded for the run; it reads the
events list further back until it finds one or has read the whole list. An approval at
another step, one given outside the client, or a record the board cannot answer
does not count, and the override is refused; the error says when the record
could not be read. The gate seals the run `passed` when it accepts the override,
and `failed` when it refuses it.

**Waiting out a long step.** Every `axi run`, `axi respond` and `axi answer`
waits `<w>` seconds: 1800, or less when less budget is left. The budget is the client limit
`release_gate_wait_ms` (two hours; a project sets `value` under
`[limits.release_gate_wait_ms]` in its `crucible.toml`). When a call ends
without an answer and `axi status` shows the run still going, the gate spends
that wait and reattaches. Once the budget is spent with the run still going,
the gate answers outcome `running` (`ok: false`, exit 1), files its record
`running` with the stages reached, and brings nothing home. Outcome `running`
means: run the gate again. It reattaches the same run.

After the run ends, `no-mistakes axi sync --recover` brings the run's fix
commits onto the local release branch. Nothing is pushed to origin. The gate
repository (the `no-mistakes` remote) does hold the submitted branch: `axi run`
submits it there, and a run leaves its recovery ref beside it.

**The release checks, then verification.** When nothing stopped and the run
passed, the gate runs two stages of its own. Neither commits or pushes anything.
First, `release-checks`: `CHANGELOG.md` as committed at `HEAD` must hold a dated
`## [X.Y.Z] - YYYY-MM-DD` section with notes under it. Then the project's
`[release] check` (from its own `crucible.toml`) runs once in the project
directory, without a shell, with `{release}` replaced by the label. A non-zero
exit stops the gate and shows the command's own stdout and stderr. A project
that declares no check passes on the CHANGELOG alone, and the stage says so.
Crucible declares `check = "scripts/release.sh check {release}"`. Once the
checks pass, `verification` runs one full `pre-merge-gate --release X.Y.Z`
through the same client, under the gate's agent. It is never scoped, and it
files every suite under the release. A red suite stops the gate, naming the red
suites. Each stage that ran is listed in `steps` after no-mistakes' steps, as
`{step, status, detail}`.

**Reading the envelope.**

- `release`, `branch`, `base` and `baseTag` (the newest release tag, or null).
- `run` and `outcome`: the run's id and the outcome no-mistakes reported.
- `steps`: each pipeline step with its status.
- `fixes`: each commit the run brought onto the branch, `{sha, subject}`.
- `findings`: at outcome `awaiting`, every finding at the parked gate.
- `gate`: at outcome `awaiting`, what the parked gate says beyond its findings.
- `stopped`: each finding filed for the run that nobody answered,
  `{id, step, severity, file, description}`.

`ok: true` and exit 0 only when `stopped` is empty, the outcome is `passed` (or
`passed-with-override` with the user's approval at `test` on record), and both `release-checks` and `verification` passed. Otherwise `ok: false` and exit 1,
with an `error` naming the stopping findings, the outcome, or the stage that
stopped, and a `help`.

**The record on the board.** The gate files its record as it goes: a
`release-gate` milestone under the release, at each change of the step ladder,
after each no-mistakes answer, after `release-checks`, as `verification`
starts, and at the end. A filing the
board refuses or cannot be reached for is a warning in `warnings` only; the
gate goes on and its outcome is unchanged.

**After a stop.** A stopping finding is the user's to rule on. A defect they
rule on becomes a release-fix CR on the release branch. Once it lands, run
`release-gate` again. A second run resumes:

- a run still active on the branch is reattached (`axi run` with no intent)
  and driven on;
- a finished run whose fix commits are still in the gate is recovered first,
  and the new run starts from the branch with those commits on it.

It never starts a fresh pipeline that drops an earlier run's fixes.

**Reading the last result.** `--status` reads the gate's record and runs
nothing:

```bash
release-gate --release X.Y.Z --status
```

It makes one read of the release's `release-gate` records on the board and
answers the newest run's newest snapshot: `release`, `gateRun`, `outcome`,
`head` (the commit it was filed on), `stoppedAt` (the first failed stage, else
the first stopping finding's step; absent when none) and `filedAt`. It exits 0
whatever the outcome. It needs no `--agent` and works on any branch. No record,
or a board that refuses or cannot be reached, answers `ok: false`, exit 1.
`--status` answers nothing: given with `--respond`, `--answer`, `--findings`,
`--ignore`, `--instructions` or `--text`, it is refused (`ok: false`, exit 1),
and nothing is sent to no-mistakes or read from the board.

**`finish` needs a passed gate.** On `release/*`, `scripts/release.sh finish
X.Y.Z` reads `release-gate --release X.Y.Z --status` through the repo client
before it writes anything. It refuses unless the newest run passed on `HEAD`,
naming `scripts/release.sh gate X.Y.Z` as the fix. A board it cannot read
refuses the finish. A hotfix finish has no gate guard.

## Agent liveness and cycle bindings

**Liveness.** The board reads each agent's liveness from how long it has been
silent: `online`, then `stale` after 1 minute, `tombstoned` after 5 minutes, and
removed after 1 hour. A project can set its own thresholds, in milliseconds,
with a PATCH on the project: `{"liveness": {"t1_ms": …, "t2_ms": …, "t3_ms": …}}`
(stale, tombstoned, removed; each must be larger than the one before).

**An orchestrator is never removed for silence.** An agent registered as
`ORCHESTRATOR` reads `tombstoned` once it passes the removal window, but it stays
registered until it unregisters, so its next verb works. Every other role is
removed as before.

**A silent orchestrator with an open session reads `stale`.** Its session is
never abandoned for silence, so the agents' read (`GET /api/v2/agents`) never
calls it `tombstoned`: past the tombstone time, however long, it reads `stale`,
keeps its idle line, its running time goes on, and it counts among the agents
online in the projects' read. Once its session ends, or with none started, it
reads `tombstoned` as before; so does any other role with an open session. Its
open runs are swept all the same: a run it left open is aborted `agent died`
once it has been silent past the tombstone time, as for any agent.

**The idle line names the last run by its outcome.** An agent's row keeps its
last run's outcome (a test run's tally, a compile or lint record, a refusal)
and that outcome's time, written only by the ingest routes. The line reads
`last run <outcome>, <its age>`, whatever the agent said since; a run that
writes no outcome (an abort, a gate) leaves it as it was. With no outcome on
the row, as after registering anew once it unregistered, it reads `seen <age>`.
The agent's raw `message` is unchanged.

**A finished cycle frees its agents.** When a cycle becomes done, every agent
bound to it is unbound. When a plan is closed or aborted, every agent bound to
any of its cycles is unbound. Only the binding is cleared: the agent's
registration, role and liveness stay as they were. A failed or skipped cycle
keeps its bindings until its plan is closed or aborted. So an orchestrator that
the pre-merge gate bound to a cycle can close its own CR without unregistering
and registering again.

**A run that carries no cycle is refused while one is active.** Before its
runner starts, a client run with `--agent` asks the board for the agent's
binding, unless it gives `--cycle` or its run context carries
`context.cycleId`, which attribute it without asking. If the board answers
that the agent is bound to no cycle (or does not hold it), the run gives no
`--release`, and the project has an active cycle, the run is refused:
`ok:false`, `error: unattributed-run-refused`, a non-zero exit, nothing run
and nothing filed, and `help[]` naming the call again with `--cycle` and the
active cycle's id, then `register --agent <id> --role <role> --cycle <that id>`.
There are four ways through: run as an agent registered bound to the cycle
(`register --cycle <id>`), give `--cycle <id>`, carry `context.cycleId`, or
give `--release <label>` for a release's verification run (a verb that files
a result, such as `check`, takes no `--release`). A board that does not
answer lets the run go ahead; with no active cycle the run goes ahead too,
warning `no-cycle` when the board holds the agent unbound.

## Reporting an agent's session

A session is the record of one agent's dispatch, from its start to its end. It
holds the agent, its role and actor kind (agent or orchestrator), the harness,
provider, model and effort, what its work is counted against, when it started
and ended, how it ended and its verdict, the role's cap and the spend. A
dispatcher reports it for the agent it starts, so the work of a finished or
crashed agent stays on the board after its live row is gone. A session is a
record: retention never evicts it.

**The four verbs.** Every client carries them, and each sends one report to
the board and nothing else; the board counts each report on an open session,
its end included, as the agent's heartbeat.

- `session-start --agent <id> --role <role>` starts a session and answers its
  id as `session`. It also brings the agent's live row up, so the rail shows
  it. `--actor agent` or `--actor orchestrator` gives the actor kind, and
  `--started-at <ms>` the time it started, in epoch milliseconds; the board's
  clock when not given. Starting a session for an agent that still has one
  open ends the earlier one: as `abandoned` at its last sign of life when it
  already reads abandoned, else as `unknown` at the new start. Neither end is
  ever earlier than that session's own start.
- `session-start --dispatched-by <id>` names who dispatched the session, by
  its agent id on the board, such as `--dispatched-by mainline`. The start is
  the dispatch, from that actor to the agent, and an end as `done` is the agent's
  report back to it, so neither is reported a second time. A session started
  without it reads no `dispatchedBy`: who dispatched it is unknown. An empty or
  blank dispatcher is refused before anything is sent. The later three verbs
  take no dispatcher.

**Who is named, and why by agent id.** A dispatcher, an event's reporter and
a message's orchestrator are one actor, named the same way: by the agent id
the orchestrator has on the board. That is the id a message's orchestrator
reads as, the project's `WORKFLOW_ORCHESTRATOR` (see "Recording Sandesh's
messages" below), so a dispatch, an event and a message meet on one actor. A
Sandesh address, such as `Mainline - Crucible`, names a party only in a
message's record and in the project's `SANDESH_ADDRESS`. The board takes any
text as a dispatcher or a reporter, and resolves or checks none.
- `session-state` reports the state the session works in: `working`, `blocked`
  or `done`, with an optional `--message`. Done is a state, not an end.
- `session-spend` reports the spend so far.
- `session-end` ends the session with `--end-state done`, `abandoned` or
  `unknown`, and optionally its `--verdict` (kept in the words given), the
  `--acs-met` count for a VERIFY, `--ended-at <ms>`, and its spend. An end
  given no time ends at the board's now, or at the session's start when that
  is later; an end before the start is refused.

The later three name the session by `--session <id>`, or by `--agent <id>`,
which means that agent's open session. A report naming both a session and an
agent that is not its own is refused (409), and so is a field a report does
not have, at any depth (400).

**Times and the board's clock.** A `--started-at` or `--ended-at` more than
five minutes ahead of the board's clock is refused (400, naming the field),
and nothing is stored; up to five minutes ahead it is kept as given. Leave
the time out to take the board's own. Each verb answers `verb`, `ok`,
`session` and `changed`. Every verb takes `--project-dir`, and needs nothing
from the project but its `.env` key and a declared board: no test tool and no
registration first.

**By flags, or by JSON.** A report is given by flags, one per field:

```bash
.venv/bin/python clients/python-crucible.py session-start --agent dispatch-7 \
  --role VERIFY --harness pi --model claude-opus-4-5 --cycle 12
.venv/bin/python clients/python-crucible.py session-spend --agent dispatch-7 \
  --input-tokens 1200 --output-tokens 340 --cost-usd 0.42
```

or whole as JSON, from a file or from stdin, with `--report <file>` or
`--report -`. The JSON holds the schema's `version` and the verb's fields:

```bash
echo '{"version": 1, "endState": "done", "verdict": "PASS", "acsMet": 5}' |
  .venv/bin/python clients/python-crucible.py session-end --agent dispatch-7 --report -
```

The board receives the same body either way. A field given both in the JSON
and by a flag is refused.

**An agent that reports its own session is told when.** Each answer to a call
naming `--agent` reads the agent's newest session first, and offers the
report that is due as its first added `help[]` line, with the ids filled in:
`session-start` after `register`, a run, a check or a gate when the board holds
no open session, `session-state … --state working` when it holds one, and
`session-end` after `unregister` with one open. The session commands name the
next report: working leads to the spend and blocked, blocked to working, the
spend to the state and the end, the end to `unregister`. An agent silent for
half the time after which the board takes its session for lost (300 s unless
the project set its own) is warned by its next answer:

```text
warnings[1]{code,detail}:
  session-silent,"silent for 170 s; the board takes the session for lost after 300 s: session-state --session ses-… --state working"
```

The silence is counted on the board's clock: the time in its answer to the
session read (its `Date`) less the session's `lastSeen`. A client whose clock
runs ahead or behind is warned no differently, and a board that gives no time
warns of nothing. Every id put into an offered line is quoted for a shell, and
one that begins with a dash is given as `--agent=-lead`.

`<client> --agent <id>` with no command shows the home view with `caller`: the
session, its state and message, its spend and how long it has been silent. An
agent a dispatcher starts runs with `CRUCIBLE_SESSION_WRITER=dispatcher`: its
answers then offer no session command and warn of no silence. See the
clients' contract, "The caller's session".

**Spend.** The spend is given as tokens by category (`--input-tokens`,
`--output-tokens`, `--cache-read-tokens`, `--cache-creation-tokens`,
`--thinking-tokens`), the context loaded at the start apart from the work's own
tokens (`--context-tokens`), and any cost the harness reports itself
(`--cost-usd`). Each figure is a running total so far, not an increment: the
latest report wins, so a repeated or lost report does no harm. A spend gives
at least one figure: one that gives none reports nothing, and is refused.
`session-start` also takes `--billing plan` or `pay-per-token`, the role's
cap (`--cap-cost-usd`, `--cap-tokens`), and `--plan <name>`, the provider plan
the session uses, by the name that plan's `quota` reports give it (see "What
work costs: prices, budgets and plan quota" below). The plan is sent exactly
as given; an empty or blank one is refused before anything is sent. Not
given, the session's plan is its provider's only plan, or unknown.

**Spend after the end.** Spend may still arrive once a session has ended,
named by `--session <id>` (`--agent` means the agent's open session). It
changes that session's totals and nothing else: it is no sign of life for the
session, its agent's live row, or a newer session of the same agent, and nor
is a repeat of the end. Once a session has ended, its last sign of life
stands. A state report on an ended session is refused (409).

**A field not given stays unknown.** A verb sends only the fields it is
given. The board reads a field never given as absent, never as 0; a figure
given as 0 is kept as 0.

**Abandoned.** A session never reported as ended reads `abandoned` once its
agent has been silent for the project's tombstone time, counted from its last
sign of life (its own reports, or its agent's activity). It keeps the spend
last reported. Abandoned is a reading, not an end: a later report brings the
session back to `open`, and a reported end always stands. An orchestrator's
session is never abandoned for silence.

**Attribution.** A session started with `--cycle` counts against that cycle
and its CR, and binds the agent's live row to that cycle; one started with
only `--cr` counts against the CR; one with neither counts against the
project. A start with no `--cycle` leaves in place a cycle the agent already
registered with.

**The schema.** `crucible-session-report.schema.json` describes each verb's
report, and the report `quota` sends: its fields, their types, the values a
field may take, the text a field may not leave empty (`minLength`), the text
that must hold more than blanks (`words`), the fewest fields an object must
give (`minFields`), for a list its `items`, the fewest it must hold
(`minItems`) and the item field no two items may share (`uniqueBy`), and which
are required. Its `version` is 1, and a JSON report states the version it was
written to. It ships beside the clients, and an install lays it down at
`<target-dir>/clients/crucible-session-report.schema.json` and lists it in
`crucible-clients.json` under `session_report_schema` as `{path, version}`. A
verb checks its report against the schema before it sends anything: a report
that breaks it is refused with exit 2, `ok:false`, an error naming the field
and `help` naming `<verb> --help`. A report the board refuses answers the
board's error and help, with exit 1. Each verb's `--help` lists its flags.

**Whether to send it again.** Every refused answer, of these verbs and of
every other, carries `resend` beside `error`: `yes` (it never arrived, or the
board was busy and kept nothing), `no` (the call was wrong or was refused, or a
run was filed), or `check` (it was sent and its answer was lost, so it may be on
the board: read before sending). An accepted answer carries none:

```text
axi:
  verb: session-state
  ok: false
  tier: none
  events: []
  error: "connection failed: [Errno 111] Connection refused (is Crucible running at http://<host>:<port>? …)"
  resend: yes
```

A start answered `check` is not started again: a second start opens a second
session, and ends the first as `unknown`. Read first: the answer's first
`help[]` line is the read that shows whether the call was stored, here the
home view, `--agent <id>`, whose `caller` shows the session. Only an answer
whose board was never reached says to check that the Crucible server is
running; a busy board's says it kept nothing and to send the call again. The
table and its limits are the dispatcher contract's
(`docs/CONTRACT-dispatcher-and-crucible.md` §6).

**Reading sessions back.**

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/sessions?cycleId=12"
curl -s "http://<host>:<port>/api/v2/projects/<key>/sessions/<session-id>"
```

The first answers the project's sessions, newest first, filtered by any of
`cycleId`, `cr` and `agentId`. The second answers one session with its
`status` (`open`, `abandoned` or `ended`), its `attribution`, its
`latestState`, and its newest hundred state and spend reports as
`telemetry`, newest first, with `telemetryCount`, how many it holds in all.
While older reports remain, `telemetryNext` is the cursor they are read from,
a page at a time:

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/sessions/<session-id>/telemetry?before=<telemetryNext>&limit=100"
# → {"ok":true,"telemetry":[…],"totalCount":…,"next":"…"}
```

Each page gives the reports older than `before` (the newest when it is left
out), at most `limit` (100 when not given, 1000 at most), newest first, and
`next`, the cursor of the page after; the last page has no `next`. Reports
that arrive while the pages are read are never met again, and none is
skipped. Those reports are telemetry: past the project's
`telemetry_retention` the oldest go, while the session keeps its latest
state and spend totals.

**Reading only the sessions a page shows.** The sessions read takes three
selections, each repeatable, and answers their union alone, newest start
first, each session once, in the same shape:

- `newestOf=<agentId>`: the agent's newest session, by its start; an agent
  with none adds nothing.
- `ofCycle=<cycleId>`: every session of that cycle. A value that is no
  integer is refused 400.
- `ofCr=<cr>`: every session that names that CR and no cycle.

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/sessions?newestOf=green-1&ofCycle=1&ofCr=CR-A"
# → {"ok":true,"sessions":[
#     {"id":"ses-8bcf…","agentId":"green-1","role":"GREEN","attribution":{"scope":"cycle","cycleId":1,"cr":"CR-A"},…},
#     {"id":"ses-a3c4…","agentId":"red-1","role":"RED","attribution":{"scope":"cycle","cycleId":1,"cr":"CR-A"},…},
#     {"id":"ses-f90a…","agentId":"gap-1","role":"VERIFY","attribution":{"scope":"cr","cr":"CR-A"},…}],
#   "totalCount":3}
curl -s "http://<host>:<port>/api/v2/projects/<key>/sessions?ofCycle=abc"
# → {"ok":false,"error":"ofCycle must be an integer cycle id (got \"abc\")"}
```

Each selection is a seek on its own index, so a read costs what it answers,
not what the project holds. A session's start, state, spend and end are each
announced on the live feed once, after they are stored, as
`{"type":"sessions","projectKey":…}`, never as `events`; a report on a live
agent's session is announced on `agents` too, since the agent was seen.

## What work costs: prices, budgets and plan quota

The board shows what work costs, in US dollars, and how much of a provider
plan it used. It never enforces either: spend over a cap or a budget reads as
over, and nothing is refused or stopped.

**The price table.** The shipped `crucible.toml` (`src/crucible.toml`, beside
the shipped limits) holds the price table under
`[prices.<provider>."<model>"]`: US dollars per million tokens for `input`,
`output`, `cache_read` and `cache_write`, with the vendor's published `source`,
the date it was read (`as_of`) and a `note`. Those three are for the reader
and price nothing. A session's cost is derived from its tokens when it is
read, and never stored: input × `input`, output × `output`, cache-read tokens
× `cache_read` and cache-creation tokens × `cache_write`, summed. Thinking
tokens are part of output and are never added to it. A cost the harness
reports itself (`--cost-usd`) is kept beside the derived one, as
`spend.costUsd`.

To override a price, or add a model or a provider, write it in the
`crucible.toml` beside the board's database (the file its limits and
`[server]` table live in). A field set there replaces the shipped one, and the
fields it leaves out keep the shipped values:

```toml
[prices.anthropic."claude-opus-5-6"]
output = 18.0

[prices.acme."flat-1"]
input = 1.0
output = 2.0
```

The table is read when a cost is, so an edit prices the next read with
nothing restarted. A price there that is no number of 0 or more is refused,
keeps the shipped price, and is named on the boot banner.

- **A cost is unknown, never 0,** when the session names no provider or no
  model, the table has no entry for that provider and model as written, the
  entry has no `input` or `output` price, the session reported no input or
  output tokens, or it reported more than 0 tokens of a category its entry has
  no price for.
- **A cost on a plan is notional:** the list price of the tokens, which the
  plan does not bill. A session started with `--billing plan` reads
  `notional: true`, one with `--billing pay-per-token` reads
  `notional: false`, and one that never said how it is billed reads no
  `notional` at all: whether its cost is real is unknown.
- **A long prompt is priced at the base price.** Some models cost more per
  token past a prompt length; a session's totals do not tell how long each
  prompt was, so the table holds the base price and the entry's `note` says
  so. Batch, fast, flex, priority and regional prices are left out too.

A session's derived cost reads back on the session as `derivedCost`, with
its `usd` and, when the billing was said, `notional`:

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/sessions?cr=CR-A"
# → {"ok":true,"sessions":[{…,"billing":"plan","plan":"max",
#     "derivedCost":{"usd":0.01092,"notional":true}}],"totalCount":1}
```

**What work costs is one rule, on every read.** The queue, its waves, the
agent's card and the indices all read a session's cost the same way:

- the board's own price (its derived cost) when it has one, `source: board`,
  with `notional` as the session's billing says;
- without one, the figure the session's harness reported (`--cost-usd`),
  `source: harness` and `notional: false`: the board did not price it;
- with neither, no cost: the session counts as `unpriced`, never as 0.

Costs of different kinds are never added together. A sum is a list of costs,
one per kind, in a fixed order: the board's billed, the board's notional, the
board's of unsaid billing, then the harness's. Each reads `{source, notional,
usd}`, and the board's of unsaid billing carries no `notional`. Only a
judgement against dollars, a cap or a budget, adds the kinds up.

**A role's cap.** The dispatcher reports the role's cap with each session
(`session-start --cap-cost-usd`). A CR's spend is the sum of its sessions'
costs, one per kind. Its sessions that have a cap are read against the sum of
those caps; a session without one counts in the spend, never in whether the
CR is over.

**A wave's budget.** The orchestrator declares a wave's budget, in US
dollars, through `wave-sequence`, with or without `--crs`:

```bash
.venv/bin/python clients/python-crucible.py wave-sequence --release 1.1.0 \
  --wave 13 --budget 12.50 --agent mainline
.venv/bin/python clients/python-crucible.py wave-sequence --release 1.1.0 \
  --wave 13 --crs CR-A --budget 0.05 --agent mainline
.venv/bin/python clients/python-crucible.py wave-sequence --release 1.1.0 \
  --wave 13 --withdraw budget --agent mainline
```

- `--budget` takes a finite number of 0 or more; 0 is a budget, not a
  withdrawal. `--withdraw budget` withdraws it. A budget both given and
  withdrawn, a budget below 0 or not a number, and a call with none of
  `--crs`, `--budget` and `--withdraw budget` are refused before anything is
  sent, with exit 2.
- A call without `--budget` or `--withdraw` leaves the budget as it stands,
  and one without `--crs` leaves the order as it stands.
- A budget alone takes any wave of a proposed release, whether or not it holds
  a CR yet; a release with no live proposal is refused (exit 1, with the
  board's help).
- The board journals every change with its author and time, and the same
  budget again changes nothing (`converged: true`).

**Reading spend back.** The queue read gives each entry's `spend` and each
wave's budget, journal and `spend`:

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/queue"
# entries[]: {…,"cr":"CR-A","spend":{
#             "costs":[{"source":"harness","notional":false,"usd":0.42}],
#             "capUsd":0.5,
#             "capped":[{"source":"harness","notional":false,"usd":0.42}],
#             "sessions":1,"unpriced":0,"uncapped":0,"over":false}}
# waves[]:   {"release":"1.1.0","wave":"13",
#             "budget":{"usd":0.05,"author":"mainline","at":…},
#             "budgetJournal":[{"usd":12.5,…},{"usd":0.05,…}],
#             "spend":{"costs":[{"source":"harness","notional":false,"usd":0.42}],
#                      "sessions":1,"unpriced":0,"uncapped":0,"over":false}}
```

A CR's `spend.costs` is its priced sessions' costs, one per kind, and `[]`
when none is priced, never 0. `capUsd` is the sum of its sessions' caps,
absent when none has one, and `capped` the costs of its priced sessions that
have a cap, one per kind. A wave's `spend.costs` is the sum over the CRs it
holds now, against its `budget.usd`. `sessions` counts the sessions,
`unpriced` those whose cost is unknown, and `uncapped` those reported without
a cap. A CR's `over` is true when every capped dollar, of whatever kind, is
above `capUsd`, so a session without a cap never decides it, and a capped
session whose cost is unknown adds its cap and no cost. A wave's `over` is
true when every dollar of its `spend.costs` is above its `budget.usd`. A withdrawal is a journal row
`{"withdrawn":true,"author":…,"at":…}`, and the wave then reads no `budget`.

**A plan's quota.** A provider plan's windows (each window's name, the share
of it used and when it resets) are reported by any project's agent through
`quota`, as the vendor shows them. Reading them from the vendor is the
dispatcher's work, not the board's. One window by flags, or one or several
whole as JSON, from a file or stdin:

```bash
.venv/bin/python clients/python-crucible.py quota --agent mainline \
  --provider anthropic --plan max --window week --used-percent 30 \
  --resets-at 1798761600000
echo '{"version": 1, "provider": "anthropic", "plan": "max", "windows": [
  {"name": "session", "usedPercent": 81, "resetsAt": 1798700400000},
  {"name": "week", "usedPercent": 37.5, "resetsAt": 1798761600000}]}' |
  .venv/bin/python clients/python-crucible.py quota --agent mainline --report -
```

`--used-percent` is a number of 0 or more, above 100 when the vendor reports
it so; `--resets-at` is a whole number of epoch milliseconds. A report
missing `--agent`, a provider, a plan or a window, a window without a name or
a name given twice, or a field the report does not take, is refused before
anything is sent, with exit 2 and an error naming the flag or the field. The
session report schema describes the JSON report under `quota`. `quota` sends
one `POST /api/v2/quota` and answers `verb`, `ok` and `changed`; it needs no
registration and is no heartbeat.

Quota is board-wide: one plan, whichever project's agent reports it. Every
report is kept. A window past its reset reads unknown until it is reported
again. Name the plan a session uses with `session-start --plan`, by the same
name.

**How a project's share is estimated.** The vendor gives one figure for the
whole login, so a project's share is an estimate, and it reads
`estimate: true`. What a window grew by between two reports goes to the
projects whose sessions on that plan spent in between, in proportion to their
cost through the price table. A session counts for a plan when it is billed
on a plan and names that plan, or names none while its provider has exactly
one plan. Three things are *outside tracked projects*: growth while no priced
session spent, what was used before the window's first report, and the share
of a deleted project. After a reset a window counts from 0 again. The parts,
`projects[].usedPercent` and `outside`, add up to the vendor's figure;
`unpriced` counts the sessions that spent on the plan without a price.

```bash
curl -s "http://<host>:<port>/api/v2/quota"
# → {"ok":true,"plans":[{"provider":"anthropic","plan":"max",
#     "reportedAt":…,"projectKey":"<reporter's project>","windows":[
#     {"name":"week","usedPercent":37.5,"resetsAt":1798761600000,
#      "shares":{"estimate":true,"projects":[{"projectKey":"<key>",
#      "usedPercent":7.5}],"outside":30,"unpriced":0}}, …]}]}
```

## Reading the indices

The indices are read at the SCRUM as a judgement's inputs. None carries a
target, a threshold, a colour or a ranking, and none is a score. They are
worked out from the records alone when they are read, and nothing is stored.
`activity` reads them for one scope at a time, with no `--agent`, whether a
cycle is active or not:

```bash
# A CR
.venv/bin/python clients/python-crucible.py activity --cr CR-A
# A wave of a release
.venv/bin/python clients/python-crucible.py activity --release 1.1.0 --wave 13
# A release
.venv/bin/python clients/python-crucible.py activity --release 1.1.0
# Any scope, its spend grouped by role, harness, provider or model
.venv/bin/python clients/python-crucible.py activity --release 1.1.0 --by role
.venv/bin/python clients/python-crucible.py activity --release 1.1.0 --wave 13 --by harness
.venv/bin/python clients/python-crucible.py activity --cr CR-A --by provider --format json
.venv/bin/python clients/python-crucible.py activity --release 1.1.0 --by model --full
```

Each call sends one `GET /api/v2/projects/<key>/analytics/activity` with the
scope and the grouping as `cr`, `release`, `wave` and `by`. Some calls are
refused before anything is sent, with exit 2 and an error naming the flag:

- one with no scope;
- `--wave` without `--release`;
- `--cr` beside `--release` or `--wave`;
- a `--by` that is not one of the four, written exactly;
- an empty value.

The board refuses a CR it does not hold, and a release or wave no CR was
planned into. The client then exits 1 with the board's error. A board that
does not answer also gives exit 1.

**The scope.** A scope's CRs are the queue's, in its order. A voided or
superseded CR is left out, because it delivered no work. `crs` lists the
scope's CRs and `merged` those whose plan closed with a merge commit. What is
said of merged CRs counts an unmerged CR towards nothing, but its spend is
still the scope's.

**What each index rests on.** Each index says how many of the scope's CRs it
rests on (`restsOn`) out of how many it could (`of`). Where an input can be
unknown, `leftOut` lists the CRs left out for want of it. A figure over no CR
is unknown, and the client writes it as `null`, never 0: over a scope that
holds no CR (a voided CR's, or a wave whose every CR is voided) `repaired`,
`byType` and `noGoal` are each `null`, every index resting on 0 of 0. A 0 the
board gives is a real 0.

- **ACs delivered** (`acsDelivered`): `met` is the ACs met and `approved` the
  ACs approved, summed over the merged CRs that carry both: the ACs declared
  on `cr-plan --acs`, and the ACs met that its latest plan's VERIFY reported. A
  merged CR missing either is left out.
- **First-pass yield** (`firstPassYield`): `firstPass` counts the merged CRs
  with no fix cycle worked and no late spec edit. A CR whose late spec edits
  nobody reported (`cr-close --late-spec-edits`) is unknown and is left out.
  A fix cycle counts as worked when it is active, done or failed, an aborted
  plan's included; a skipped one does not count.
- **Repair rate** (`repairRate`): `repaired` counts the scope's CRs that
  another CR declares it corrects (`cr-plan --corrects`), a voided or
  superseded corrector left out. It rests on every CR of the scope.
- **Spend per accepted AC** (`spendPerAcceptedAc`): this rests on the merged
  CRs that declare their ACs met and have at least one session. Their
  `acceptedAcs` is the sum of their ACs met. `tokensPerAc` and `costsPerAc`
  are their tokens and costs divided by it, each kind of cost on its own.
  `unpriced` counts the sessions among theirs that have no price, the
  sessions the cost beside it is summed over, so a cost with any unpriced
  session under it is known to be part of the whole. `parts` gives the same
  three for build, check, rework and work outside any cycle. A part with no
  session among those CRs is none, not unknown: `tokensPerAc` 0, `costsPerAc`
  `[]` and `unpriced` 0. A part whose sessions reported no tokens still has
  `tokensPerAc` `null`. Check is VERIFY's, and no record says what a gate
  cost. `costsPerPoint` divides the costs by their points, and is `[]` when
  any of those CRs declares no points; `pointsLeftOut` names those CRs. With
  no AC accepted, `tokensPerAc` is unknown and `costsPerAc` is `[]`, in every
  part too. Read cost per accepted AC beside first-pass yield, and cost per
  point beside it.
- **Events per CR** (`eventsPerCr`): `byType` counts the orchestrator's events
  on the scope's CRs (`orchestrator-event`) by the type they were reported
  with, and `perCr` divides each count by the scope's CRs. What a type means
  is the reporter's.
- **Points against ACs** (`pointsAgainstAcs`): one row per CR, its `points`
  and its approved `acs`, each `null` when undeclared. It rests on the CRs
  that declare both.
- **Work by goal** (`workByGoal`): `byGoal` counts the scope's CRs under each
  goal (`cr-plan --goal`), and `noGoal` counts those without one.

**The scope's spend.** `spend` gives the scope's sessions, their tokens, their
costs and how many are `unpriced`, by the one rule above. `parts` splits
the same by the session's cycle: `build`, `check` (a VERIFY cycle), `rework`
(a fix cycle), and `outside` (a session on the CR outside any cycle).
`tokens` is every token count the sessions reported, the start-of-session
context included, and `null` when none was. With `--by`, `groups` gives one
row per value of the field. Its sessions, tokens, costs and `unpriced` are
those of all the scope's work, an unmerged CR's included. Its `tokensPerAc`
and `costsPerAc` count, as spend per accepted AC does, only the sessions of
the merged CRs that index rests on, divided by its accepted ACs, and
`perAcUnpriced` counts the unpriced sessions among them. So the groups'
figures per AC, and their `perAcUnpriced`, add up to spend per accepted AC's
own; a group made only of unmerged work reads none per AC. A session that
never reported the field is grouped under `key: null`, which is a different
group from one that reported the word `unknown`.

**How a cost says what it is.** Every cost reads `{source, notional, usd}`:

- billed: `source: board`, `notional: false`;
- notional, the list price of tokens a plan does not bill: `source: board`,
  `notional: true`;
- of unsaid billing: `source: board`, `notional: null`. Whether it is real is
  unknown, and it is never read as billed;
- the harness's figure: `source: harness`, `notional: false`.

The kinds are never added together, so a sum is a list of up to four costs.

**The size bound.** The per-CR lists are `crs`, `merged`, each `leftOut`,
`pointsLeftOut` and the rows of `pointsAgainstAcs`. Each keeps the board's first
`roadmap_list_rows` entries unless `--full` is given. `totalCount` always
gives the number of CRs in the scope. The figures, `restsOn`, `of` and the
spend are never cut.

A wave read, from a scratch board:

```bash
.venv/bin/python clients/python-crucible.py activity --release 1.1.0 --wave 13
# axi:
#   verb: activity
#   ok: true
#   scope:
#     release: 1.1.0
#     wave: "13"
#   crs[2]: CR-A,CR-B
#   merged: []
#   indices:
#     acsDelivered:
#       restsOn: 0
#       of: 0
#       leftOut: []
#       met: null
#       approved: null
#     …
#     pointsAgainstAcs:
#       rows[2]{cr,points,acs}:
#         CR-A,3,4
#         CR-B,5,null
#       restsOn: 1
#       of: 2
#     workByGoal:
#       byGoal:
#         "faster scrums": 1
#       noGoal: 1
#       restsOn: 2
#       of: 2
#   spend:
#     sessions: 1
#     costs[1]{source,notional,usd}:
#       harness,false,0.42
#     unpriced: 0
#     tokens: 1200
#     parts:
#       …
#       outside:
#         sessions: 1
#         costs[1]{source,notional,usd}:
#           harness,false,0.42
#         unpriced: 0
#         tokens: 1200
#   totalCount: 2
.venv/bin/python clients/python-crucible.py activity --wave 13
# → exit 2, error: "--wave needs --release: …"
.venv/bin/python clients/python-crucible.py activity --cr CR-Z
# → exit 1, error: "could not read the indices of CR CR-Z: HTTP 404: …the queue holds no CR CR-Z…"
```

## Recording an orchestrator's events

An orchestrator's event is a record of something the orchestrator did that no
run or session shows: a ruling asked, an override consented to, a routing
changed, a gap analysis started or finished. It holds its type, its reporter,
a short text, the time it happened, and a cycle, a CR or neither. The type is
the reporter's own word, kept exactly as given: the board gives it no meaning
and refuses no type for its name. The event's cycle may have finished.

Every client records one with `orchestrator-event`, which sends one
`POST /api/v2/orchestrator-events` and nothing else: no registration first, no
heartbeat and no test tool. `--agent` names the reporter by its agent id on
the board, the same id a dispatcher is named by, and is sent as `reporter`. `--agent`, `--type` and `--text` are required and must hold
more than blanks; no environment variable stands in for `--agent`. `--cycle`
and `--at` (epoch milliseconds, the board's clock when not given) are whole
numbers. An event on a cycle counts against that cycle's CR, and a `--cr` given
with a `--cycle` must be the cycle's CR. One on a cycle:

```bash
.venv/bin/python clients/python-crucible.py orchestrator-event \
  --agent mainline --type ruling-asked \
  --text 'asked the user whether the gate may skip lint' --cycle 12
```

and one on neither a cycle nor a CR:

```bash
.venv/bin/python clients/python-crucible.py orchestrator-event \
  --agent mainline --type routing-changed \
  --text 'moved the work to Track 2'
```

The verb answers `verb`, `ok`, `changed`, the event's `id` and a `help` naming
the next commands (the board's own address for reading the events back is not
passed on), as TOON, or as one JSON object with `--format json`. An event missing a
required flag, with a blank one, or with a `--cycle` or `--at` that is not a
whole number is refused before anything is sent: exit 2, `ok:false`, an error
naming the flag. A cycle the project does not hold is refused by the board
(400), and so is a CR that is not the cycle's (409): the client answers the
board's error and its help, a line naming the board's address left out, with
exit 1, and nothing is recorded.

**Reading events back.**

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/orchestrator-events?cycleId=12"
curl -s "http://<host>:<port>/api/v2/projects/<key>/orchestrator-events?cr=<cr>"
curl -s "http://<host>:<port>/api/v2/projects/<key>/orchestrator-events?since=<ms>&until=<ms>"
```

The read answers the project's events, newest first, with `totalCount`, how
many match in all. It is filtered by any of `cycleId`, `cr`, and the time from
`since` (included) to `until` (left out), both in epoch milliseconds. It gives
the newest hundred, or `limit` (1000 at most); while older events remain,
`next` is the cursor they are read from, with `before=<next>`.

## Recording Sandesh's messages

Sandesh reports each message it carries to the board itself, as one
`POST /api/v2/messages`. The record holds `version` (1), `store`, `id`,
`inReplyTo`, `sentAt` (UTC to the second), `kind` (`request`, `directive`,
`fyi` or `reply`), `subject`, `from` (`address` and `project`) and
`recipients` (each an `address`, a `project` and a `role`, `to` or `cc`). It
carries no body or summary, and the board keeps no field the record does not
name. The board keeps each record once, as sent, by its `store` and `id`: a new
one is answered 201 with `changed: true`, a repeat 200 with `changed: false`,
adding nothing, and a malformed one 400 with the reason. The post needs no
project key and no registered caller.

```bash
curl -s -X POST -H 'content-type: application/json' \
  -d '{"version":1,"store":"sandesh-main","id":17,"sentAt":"2026-12-19T03:22:56Z","kind":"request","subject":"the gate is red","from":{"address":"Mainline - Crucible","project":"Crucible"},"recipients":[{"address":"Track 1 - Crucible","project":"Crucible","role":"to"}]}' \
  "http://<host>:<port>/api/v2/messages"
```

**How much a message may hold.** A message is never deleted, so what one keeps
is bounded. Its `subject` holds at most 1,000 characters, and it names at most
100 `recipients`. Its `store`, and each `address` and `project` of a party,
hold at most 500 characters each. A character is a Unicode code point, not a
byte: `ü` and `😀` count one each. Its `sentAt` is no more than 5 minutes
ahead of the board's clock, the most any reported time may be, a session's
`startedAt` included. A record beyond any of these is malformed: it is refused 400
naming the field and its limit, and nothing is kept.

**Which project reads a message.** The board maps a message when it is read,
through three keys of a project's metadata:

- `SANDESH_PROJECT`, the project's name in Sandesh. A project reads every
  message that names it as sender or recipient, those sent before the key was
  recorded included. A project without it reads no messages.
- `SANDESH_ADDRESS`, the address of the project's orchestrator in Sandesh.
- `WORKFLOW_ORCHESTRATOR`, that orchestrator's agent id on the board.

A party at the project's `SANDESH_ADDRESS` reads as the project's
orchestrator, with `orchestrator` set to its `WORKFLOW_ORCHESTRATOR`. Another
address of the project, such as a Track's, reads as the project's own, under
its address. A party of another project the board maps the same way reads as
that project's, with its `projectKey`. A party of a project the board does not
map is an external party: it reads `external: true`, under its own address and
project.

The keys are recorded on a project by its orchestrator, a registered
`ORCHESTRATOR`, with `project-meta`:

```bash
.venv/bin/python clients/python-crucible.py register --agent mainline --role ORCHESTRATOR
.venv/bin/python clients/python-crucible.py project-meta --agent mainline \
  --set SANDESH_PROJECT=Crucible --set 'SANDESH_ADDRESS=Mainline - Crucible' \
  --set WORKFLOW_ORCHESTRATOR=mainline
```

**What may be missed.** Sandesh reports a project's messages only once it is
told to. It tries each report once, within its one second, and never retries,
so the board may miss a message.

**Reading messages back.**

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/messages?since=<ms>&until=<ms>"
```

The read answers the messages the project reads, newest first by `sentAt`,
with `totalCount`, how many match in all. A message names no CR, so it is read
by time alone: from `since` (included) to `until` (left out), both in epoch
milliseconds. It pages as the events read does, with `limit`, `next` and
`before`.

## Reading the timeline

The Timeline tab reads the project's work through two routes.

**A stretch of time.**

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/timeline?since=<ms>&until=<ms>"
```

This answers every session, run (test runs and compiles), state change,
cycle, merge, orchestrator event and message the board holds of the stretch.
The stretch runs from `since` (included) to `until` (left out), both in epoch
milliseconds. A point record is in it when its time is. A session or a cycle is
in it when any part of it is: it began before `until` and had not ended by
`since`. One still open reaches now. Each list is oldest first, and each mark
names its lane:

- `role:<ROLE>` for a role's sessions and runs;
- `orchestrator:<agentId>` for an orchestrator's sessions, its events, and the
  messages of the project, which stand on the lane of its
  `WORKFLOW_ORCHESTRATOR`;
- `unknown` for a run whose agent had no session at the time and filed no role.

A run stands on the lane of the session its agent had open at the time.
Without one, it stands on the lane of the role it was filed with. Each lane
gives the spend of its sessions shown, read as the queue reads a CR's: one sum
per kind of cost, against the sum of their caps. A session of unknown cost is
counted as unpriced, never priced at 0.

Whose clock each kind reads:

| Kind | Its time |
|---|---|
| session | its start and its end |
| run | when it was filed; an aborted run, when it was aborted |
| state change, spend report | when it was reported |
| cycle | its activation and its end |
| merge | its plan's close |
| orchestrator event | its `at` |
| message | its `sentAt` |

A session's `spend` gives its spend reports in the stretch, led by its last
report before the stretch, each costed by the one rule.

A message gives its sender and its receivers, each with its address and
project. A message that answers another gives that one's id as `inReplyTo`. A
message that has been answered gives `answeredAt`: when the first message of
its own store that answers it was sent, whoever sent it, wherever that answer
lies in time. It has no `answeredAt` when no answer is on record. The page draws from
these the arrows between lanes, and the lanes of other projects.

A stretch longer than 31 days is refused 400; one of 31 days exactly is
answered. An end that is missing, an end that is not a whole number of
milliseconds, and `until` before `since` are each refused 400.

**Where the records reach.** The answer's `reach` gives `first`, the time of
the first record the board holds of the project. `first` is absent when the
board holds none. Retention removes old runs (the project's `retention`) and
old state and spend reports (`telemetry_retention`). Once it has removed any of
a kind, `wholeSince` gives, for that kind (`runs`, `telemetry`), the time of the
oldest one still held. A kind that never lost any has no `wholeSince`.

**Fitting the view to a scope.**

```bash
curl -s "http://<host>:<port>/api/v2/projects/<key>/timeline/extent?cr=<CR>"
curl -s "http://<host>:<port>/api/v2/projects/<key>/timeline/extent?release=<label>&wave=<wave>"
curl -s "http://<host>:<port>/api/v2/projects/<key>/timeline/extent?release=<label>"
```

This answers `extent`, the first and the last instant of the scope's CRs'
records: their cycles, sessions, runs, orchestrator events and merges. A span
still open reaches now. `extent` is `null` when they have none. A voided or
superseded CR counts too, because its work happened. A CR the queue does not
hold, or a release or wave no CR was planned into, is answered 404. `wave`
without `release` is refused 400.

Both routes reach the records only through the timeline's data layer.

**On the page.** From top to bottom the tab shows the scope bar, the
switches, the lanes, the axis, the orange line's row and the slider. Only the
lanes scroll, their labels with them, so the other five stay in the window
however many lanes there are. The lanes scroll by the wheel over their
labels or by their own scroll bar. The wheel over the chart still moves it in
time. The orange line's handle stands on the axis, below the lanes. The lanes
keep at least 160 px; in a window too low for that, the whole pane scrolls.
At rest the orange line stands with its handle alone. Its label comes with the
pointer over the chart, a line put in place, the focus on its handle, or the
focus in its row, and goes with them. Where the top lane has its line of
icons, the label stands below it. A lane says one word at a time: *idle*
between two of its sessions, whatever their CRs; *not started* before its first
session or run in the scope's stretch; *done*, *abandoned* or *end unknown*
after its last. A scope none of whose CRs has a session on record says
*actors unknown · cost unknown*; one with some adds how many CRs are without
sessions. Addresses, project names and subjects from outside stand isolated,
so a right-to-left mark in them turns none of the page's words.

**A tab left open** says at each moment what a tab opened then would say.
When an agent's time to be lost comes, it asks the board once, for the stretch
about now and the scope's extent, and the board's answer decides. A read that
fails ends nobody, and the tab asks again no sooner than five seconds later.
A hidden tab asks when it is shown again. Between those moments the tab reads
nothing. A fitted scope stays fitted: it follows now while its records reach
now, and stands at their extent once they don't.

**Cards.** Every mark has a card: a session, a run, a cycle, a merge, a
state, an arrow, an event and a far-out CR. It opens when the pointer rests
on the mark or the keyboard reaches it, and says who, when and how it ended.
Times are in the project's zone, with their day; what nobody reported reads
*unknown*. A card stands within the chart, below its mark where there is
room, else above, else beside, and never over the switches, the key or the
axis. A long one scrolls within itself. The pointer can move onto it. A
click or Enter on an event pins its card; Escape or a click elsewhere closes
it.

**Events are icons.** Each orchestrator event and gate is an icon on one line
above its lane's spend: a failed gate, a question asked, a ruling, a
decision, a passed gate, a note, and one icon for any other type. The key
names the icons on show. Icons too close to tell apart are one icon with
their number beside it, *99+* from a hundred on. The icon shown is the most
pressing of them, in the order above. A group grows with its number, so no
number stands on the next icon. Its card lists each event, and its foot zooms
in to part them.

**The address.** The Timeline keeps what is on show in its address, so it
can be kept and sent: `?cr=<CR>`, `?release=<label>&wave=<wave>` or
`?release=<label>` while a scope's fit is on show, `?since=<ms>&until=<ms>`
otherwise. Opened from such an address, the tab shows the same. A stretch
follows now only if it holds now. An address it cannot read opens the tab as
if it had none. The other tabs' addresses do not change.

**There and back.** A click or Enter on a run opens Runs at that run's card;
on a cycle, Workflow at its row. That page then has **← timeline**, which
brings back the view, the scope, the orange line and the lanes' scroll as
they were. The browser's Back does the same, and a reload keeps it.

**The project panel** folds by itself on the Timeline, to leave the chart its
width. Opened or folded there, it stays so on the Timeline. On every other
tab it stands as it was left there: the two choices are kept apart.

## What a CR declares, and what its close records

Beside its release, wave, title and points, a CR declares three facts with
`cr-plan`, and its close records one more with `cr-close`.

**A filed CR is declared on by its name alone.** `cr-plan --cr <cr>` with any of
`--goal`, `--corrects`, `--acs`, `--withdraw` and `--points`, and none of
`--release`, `--wave` and `--title`, changes what it gives and keeps the CR's
release, wave, title, place in its wave and dependencies as held. No question is
asked. A CR the board does not hold is refused, naming the release, wave and
title it needs, and the client shows that refusal and its help.

```bash
.venv/bin/python clients/python-crucible.py cr-plan --cr CR-42 --acs 4 --agent <orchestrator>
.venv/bin/python clients/python-crucible.py cr-plan --cr CR-42 --goal G-faster-feedback \
  --corrects CR-17,CR-19 --agent <orchestrator>
```

A CR not yet filed names its release, wave and title, and may declare its facts
in the same call:

```bash
.venv/bin/python clients/python-crucible.py cr-plan --cr CR-42 --release 1.2.0 \
  --wave 3 --title "faster feedback" --goal G-faster-feedback --agent <orchestrator>
```

Giving one or two of `--release`, `--wave` and `--title` is not declaring by name:
with `--title` alone the client asks for the release and wave, and with
`--release` or `--wave` but no `--title` it refuses with exit 2. A call with
nothing to declare is refused with exit 2. Nothing is sent in either case.

**A CR of a shipped release** takes a goal, corrections and ACs, and nothing
else: its release, wave, title and points stand as they shipped. A call that
would change any of the four is refused with a 409 naming each, and nothing in it
is written, its declarations included. The same values given again are
accepted.

**The goal it serves.** `--goal <id>` names the goal, in the project's own
words; the board keeps it as given and reads nothing into it. What the goal
means is the project's own registration, below; a CR's goal is never refused
or changed by it.

**A project's goals.** An orchestrator registers a goal under the id its CRs
name, with its promise in one sentence and what belongs under it, and can
change and withdraw it; anyone reads them. Every client does it with `goal`:

```bash
# every goal, and the goals CRs name that nobody registered (no --agent)
.venv/bin/python clients/python-crucible.py goal
# one goal whole, and its journal, newest last
.venv/bin/python clients/python-crucible.py goal --id at-a-glance
# register, or change; --under alone changes what belongs under a registered one
.venv/bin/python clients/python-crucible.py goal --id at-a-glance \
  --promise "The board shows what a project is doing, at a glance." \
  --under "The Roadmap's table, the cards of a release." --agent <orchestrator>
# withdraw it
.venv/bin/python clients/python-crucible.py goal --id at-a-glance --withdraw --agent <orchestrator>
```

A write's answer says `changed`, and its plain line is `goal: ok=True
goal=<id> changed=<bool>`. A text that begins with a dash is given as
`--promise=-5% …`. A write without `--agent`, `--withdraw` beside a text, or a
text without `--id` is refused before anything is sent (exit 2); the board's
refusals come through in its words (exit 1). The answers lead to it: the queue
names `goal` where a CR names a goal, and `cr-plan --goal <id>` for a goal
nobody registered names its registering, `goal --id <id> --promise "<words>"
--agent <caller>`. `--fields author,at` and `--full` widen the listing as the
queue's do. The same on the board's routes:

```bash
# register, or change: `promise` the first time, then either may be left out
curl -s -X POST "http://<host>:<port>/api/v2/projects/<key>/goals" \
  -H 'content-type: application/json' \
  -d '{"agentId":"<orchestrator>","goal":"at-a-glance",
       "promise":"The board shows what a project is doing, at a glance.",
       "under":"The Roadmap'\''s table, the cards of a release."}'
# {"ok":true,"changed":true,"goal":{"id":"at-a-glance","promise":…,"under":…,"author":"<orchestrator>","at":…}}
# withdraw: it stays listed, marked, with its promise; registered again, it stands again
curl -s -X POST "http://<host>:<port>/api/v2/projects/<key>/goals" \
  -H 'content-type: application/json' \
  -d '{"agentId":"<orchestrator>","goal":"at-a-glance","withdraw":true}'
# every goal, in the order first registered, and the ids CRs name that nobody registered
curl -s "http://<host>:<port>/api/v2/projects/<key>/goals"
# {"ok":true,"goals":[{"id":"at-a-glance",…,"withdrawn":true}],"undescribed":["speed"]}
# one goal and its journal, newest last; the id is URL-encoded
curl -s "http://<host>:<port>/api/v2/projects/<key>/goals/at-a-glance"
# {"ok":true,"goal":{…},"journal":[{"promise":…,"author":…,"at":…},{…,"withdrawn":true}]}
```

- A promise is one line of 1 to 200 characters, what belongs under it one line
  of 1 to 400, each not all blanks and with no control character, as an id; a
  line breaks at U+0085, U+2028 and U+2029 too. They are counted as code points
  and kept as written, never cut. An id is
  text of 1 to 100 characters, not all blanks, with no control character, and is
  compared as written: `At-a-glance` is another goal than `at-a-glance`.
- Refused with 400 naming the field: no goal or a bad id, a missing first
  promise, a bad promise or `under`, an unknown field, and `withdraw` beside a
  text. Withdrawing a goal never registered is 404. The writer must be a live
  registered orchestrator of the project, refused as `cr-plan` refuses one.
  Nothing is written on a refusal.
- Sent again as it stands, a write answers `changed: false` and journals
  nothing. Each change journals the goal as it became, whole, with its author
  and the board's time, and tells an open page to read anew. Only the project's
  deletion removes a goal or its journal.
- A goal only a CR names reads `{"id":…}` with an empty journal; any other
  unknown id is 404.

**A goal's card.** On the page a goal is a button, its name underlined with
dots, wherever it is named: the Roadmap's table and *Work by goal* on the
Indices tab. The phone's Roadmap cards name no goal. With the mouse or the
focus on it, its title is the promise in one line, with *withdrawn* in front
where it was withdrawn. A click, Enter, Space or a tap opens its card beside it,
framed in orange as the button is: the name, the promise, what belongs under it
(dim), then the figures. Escape, a click or tap elsewhere, a second click,
another goal's opening or leaving the tab closes it, and the focus stays where
it was: on the button, or where it moved on to; from nowhere, Escape brings it
to the button. A redraw that takes the goal's button away closes its card. A
click on a goal in the table neither selects nor opens its row.

- **The figures** are of the queue the page holds, for the release on show:
  `1.1.0: 7 CRs, 47 points, 21 merged`. They count the CRs of that release that
  name the goal, leaving out voided and superseded ones, then their points, then
  the points of those merged (`COMPLETED` or `COMPLETED_UNTRACKED`). A CR
  without points counts as a CR and adds `, 1 without points`. With no release
  registered they read `all releases: …`. On the Indices tab they are of the
  scope's release: the release itself, a wave's release, or a CR's release.
- A goal nobody registered says *no summary for this goal*. A withdrawn one says
  *withdrawn* above its promise as it last was. Until the goals have been read,
  or where that read failed, the card says *its summary can't be read now*. In
  each case the figures still stand.
- The page reads `GET …/goals` once, with a queue that names a goal, and again
  whenever the feed says the queue changed. It never reads the goals one by one.

**The CRs it corrects.** `--corrects <cr>[,<cr>…]` names them, comma-separated.
A CR cannot correct itself: the board refuses it, and the client shows that
refusal and its help. A corrected CR the board does not hold is accepted, with an
`unknown-corrected` warning in the envelope. A corrected CR reads the CRs that
correct it as `correctedBy`. A `--corrects` that names no CR (empty, or only
commas and blanks) is refused with exit 2 before anything is sent; the board
refuses an empty list too.

**Its approved acceptance criteria.** `--acs <n>` is how many there are, a whole
number of 0 or more; anything else is refused with exit 2 before anything is sent.

**When each is given.** The goal and the CRs it corrects are given when the CR is
filed. The criteria are given when the user approves the spec at gap analysis,
and given again when the count changes.

**They stay until changed.** A `cr-plan` that leaves a flag out leaves that fact
as it was. To withdraw one, name it in `--withdraw`, any of `goal`, `corrects` and
`acs`, comma-separated:

```bash
.venv/bin/python clients/python-crucible.py cr-plan --cr CR-42 --withdraw goal,acs \
  --agent <orchestrator>
```

A withdrawn fact reads undeclared again; `--withdraw` is the only way to
withdraw one. A name that is not one of the three, or a fact both given and
withdrawn in one call, is refused with exit 2 and nothing is sent. Every declaration, change and withdrawal is journalled with its
author and time. None of them moves the burndown. When `cr-plan` asks for a
missing `--release` or `--wave`, the commands it offers keep the facts given.

**Criteria met.** How many criteria were met is not declared: it is the count a
VERIFY session reported when it ended (`session-end --acs-met <n>`), and it
belongs to the plan that VERIFY worked on.

- A VERIFY bound to a cycle belongs to that cycle's plan. One naming only its CR
  belongs to the CR's plan open when it ended, else to the CR's latest plan then,
  else, with no plan at all, to the CR alone. A plan filed after it ended never
  takes it.
- Each plan reads the count of its latest VERIFY to end that reported one; of two
  ending at the same instant, the one recorded last. A later VERIFY of the same
  plan, a fix cycle's included, replaces the earlier count. A VERIFY that reports
  no count leaves the earlier one standing.
- A CR reads its latest plan's count. After an aborted plan, the aborted plan
  keeps its own count, and the plan filed after it, and so the CR, read none
  until that plan's own VERIFY reports. A merged plan keeps its count when a
  later plan of its CR is verified. A count that belonged to the CR alone no
  longer reads on the CR once it has a plan.

**Late spec edits.** `cr-close --late-spec-edits <n>` records, on the plan it
closes, how many commits changed the CR's spec after its branch was cut, the
close-out's own edit left out. The orchestrator counts them with git where
`cr-close` runs: on `develop`, after the feature branch's merge commit, the
commit `cr-close --commit` is given. The close-out's edit to the spec is the
branch's last commit to it, made before the merge:

```bash
spec=docs/changes/CR-42-faster-feedback.md
merge=<the merge commit cr-close is given>
base=$(git merge-base "$merge^1" "$merge^2")
closeout=$(git log -1 --format=%H "$base..$merge^2" -- "$spec")
git rev-list --count "$base..$closeout^" -- "$spec"
```

`base` is where the branch was cut: the merge's two parents' common ancestor.
`closeout` is the branch's last commit to the spec, the close-out's own edit,
and the range runs from the cut to just before it. The count is a whole number
of 0 or more; anything else is refused with exit 2 before anything is read or
closed. A refusal that offers a
re-run of `cr-close` keeps the count in the command it offers, and the envelope
of a close states the count it recorded.

**What reads unknown.** A CR with no goal reads its goal as null: no goal
declared. One with no criteria reads `acs` as null: not yet approved. With no
VERIFY count, `acsMet` reads null, and a close not given `--late-spec-edits` reads
null: unknown. A count of 0 reads 0, which means none.

**Reading them back.** The queue reads every fact for each CR, with the columns
asked for by name; the default columns stay as they are:

```bash
.venv/bin/python clients/python-crucible.py queue \
  --fields goal,corrects,correctedBy,acs,acsMet,lateSpecEdits
```

The plans list (`GET /api/v2/projects/<key>/plans`) carries the CR's facts on each
plan, with that plan's own `acsMet` and `lateSpecEdits`, and the history
(`GET /api/v2/projects/<key>/history`) carries them in each release row's
`crFacts`.

## Filing a plan: one open CR per lane

A plan is filed with `plan-file` (`POST /api/v2/projects/<key>/plans`). **One lane
holds at most one open CR**: while another CR has an open plan on the lane the new
plan would take, the board refuses it and stores nothing, neither the plan nor a
`--release` CR's queue row. Every open plan counts, in any wave, whether or not
either CR is in the queue.

- **Solo project** — its queue declares at most one track. One lane: every plan is
  on it, whatever its track.
- **Multi-track project** — its queue declares more than one track. A plan's lane
  is its track (`$WORKFLOW_ROLE` at `plan-file`), normalised to `track-<n>`, so
  `2`, `track-2` and `Track 2` are one lane. A plan with no track, or with
  `mainline` as its track, is on the Mainline lane.

```sh
# → 409 {"ok":false,"error":"CR-A has an open plan (plan 12) on this plan's lane — …",
#        "code":"in-flight","openCr":"CR-A","openPlanId":12,"lane":null,"help":[…]}
```

`code` is `in-flight`, the word `next` uses for `HOLD`. `openCr` and `openPlanId`
name the CR and plan that hold the lane (the lowest plan id when a board already
holds more than one); `lane` is `track-<n>`, or `null` for the Solo and the
Mainline lane. `plan-file` prints the same fields in its `ok: false` envelope, with
`cr` still the requested CR. **To free the lane**, close the holder's plan
(`cr-close --cr <openCr> --commit <sha> --agent <agentId>`) or abort it
(`abort --cr <openCr> --user-approved --reason <reason> --cause
<spec-design|gap-analysis> --spec-ref <ref> --agent <agentId>`, its change record),
then file again; `next` shows what the board holds.

The wave guard answers before this one: a plan for a CR in another wave while a
wave holds open work is refused 400 `already-active`, and one whose earlier wave
is unfinished 400 `out-of-order`. Re-filing a CR whose own plan is still open is
refused 400, as before.

**`next` agrees with this refusal.** `next`'s `in-flight` names the CR whose open plan
holds the lane, by the refusal's own rule: the lane asked about is the `--track` value, or
no track (a Solo project has one lane), and every open plan counts by **its own track**, in
any wave or release, queued or not. `next` answers `HOLD` `in-flight` exactly when the lane
refusal (409 `in-flight`) would refuse `plan-file` for the CR it names, and both name the
same holder (`trigger.cr`, `openCr`). The wave guard answers first and is not what `next`
reports: where it refuses (`already-active`, `out-of-order`), `plan-file` is refused 400 with
its code instead. A queue entry reading `IN_PROGRESS` holds nothing by
itself. Close or abort the holder's plan as above, then file again.

## Lint

Every client has a `lint` verb. It runs the linter a project declares in a `[lint]` table of its
`crucible.toml` and, given an agent id, files the output on the compile route as a lint record. The linter's exit
is the verdict.

```toml
[lint]
command = ["ruff", "check", "--output-format", "concise", "."]
format = "ruff"
```

- `command` is required: a non-empty list of non-empty strings, run in the project directory (bun: its package
  directory). A first word holding a `/`, such as `.venv/bin/ruff`, resolves against that directory; any other is
  looked up on PATH. A command that is not found is refused, naming it.
- `format` is optional: the board's decoder for the output (`ruff`, `clippy`, `go vet`, `gcc` and so on).
- `name` is optional: the linter's name on the board. Without it the record is marked with `format`, else the
  basename of the command's first word (`ruff` for `.venv/bin/ruff`).
- A malformed table is refused, naming its file, before anything runs.

**The defaults.** With no `[lint]`, rust runs `cargo clippy --workspace --all-targets --all-features -- -D warnings`
(with `CARGO_BUILD_JOBS`, as its gate always has), and go runs `go vet ./...` in each module. python, bun, maven
and arduino have no default: their `lint` answers `skipped: not-declared`. A declared `command` replaces a default.

**The gate.** Each client's `pre-merge-gate` runs a fail-fast lint stage: after `check` in python and bun, after
`compile` in arduino, and first in rust, go and maven (before docker-up, so a lint failure starts no container). A
failing lint stops the gate at `stage: lint` with a `lint-gate-abort` warning. With nothing declared and no default
the gate goes on with a `lint-not-declared` warning. `--skip-lint` skips the stage (rust keeps `--skip-clippy` as
its alias); `--skip-check` never skips lint.

**Warning: the install's table is inherited.** The table resolves as `[gate]` does: the project's own
`crucible.toml` first, then the install's, the first file that parses winning. A project file without `[lint]`
hides the install's. But a project with no file of its own inherits an install-wide `[lint]`, whatever its stack,
and that table replaces the stack's default: a rust project would run the install's ruff instead of clippy. Declare
`[lint]` per project, not in the install's file.

**This checkout's own table.** Crucible's root `crucible.toml` is git-ignored operator state, so a new checkout adds
the table itself, beside its `[client]` url:

```toml
[lint]
command = ["ruff", "check", "--output-format", "concise", "clients", "crucible_axi", "tests"]
format = "ruff"
```

The ruff rule set itself is the tracked `pyproject.toml`'s. The gate then lints the checkout's python before its
tests.

## Unit check

A project may declare a unit-check stage for its gate, in a `[unit-check]` table of the same `crucible.toml`. Each
client's `pre-merge-gate` runs it right after its lint stage, in the directory lint ran in (bun: its package
directory). It runs after lint and before the gate's next stage: the tests in python, bun, arduino, rust and go;
docker-up in maven.

```toml
[unit-check]
command = ["scripts/hermetic/unit-check.sh"]
```

- `command` is required: a non-empty list of non-empty strings. Its first word resolves as `[lint]`'s does.
- `name` is optional: the stage's name in the envelope. Without it the stage is named by the basename of the
  command's first word.
- A malformed table (`command` missing, not a list, empty, or holding an empty or non-string entry; `name` not a
  non-empty string) stops the gate at `stage: unit-check`, with an `error` naming the file and the field. Nothing
  runs.
- The command runs with the gate's environment unchanged: the client adds no variable and loads no hook. The one
  exception is `pre-merge-gate --hermetic`, which runs the stage inside the hermetic namespace (see Hermetic runs
  below).

Exit 0 lets the gate go on. Any other exit stops it: the gate's one envelope reads `ok: false`, `stage: unit-check`,
the command's `exit`, and the warning `unit-check-gate-abort`, with a `help` line naming the stage and its command:
``fix what <name> (`<command's first word>`) reported, or pass --skip-unit-check``. A stage named by the basename
of the command's first word is named once, by that basename. The command's output goes to stderr, and no
regression is started or filed. The stage files nothing on the board of its own; the gate's envelope carries it.

With no table the gate goes on with a `unit-check-not-declared` warning. `--skip-unit-check` skips a declared
stage; neither `--skip-lint` nor `--skip-check` skips it.

**This checkout's own table.** Crucible's gate checks its two unit tiers as CI does, with the recording hooks loaded
and `unit-verdict.py` judging the logs (`scripts/hermetic/README.md`). The root `crucible.toml` is git-ignored, so a
new checkout adds the table itself, beside `[lint]`:

```toml
[unit-check]
command = ["scripts/hermetic/unit-check.sh"]
```

CI's `test-bun` and `test-python` jobs run the same script, one tier each, inside the standalone hermetic wrapper:
`python3 clients/_crucible_hermetic.py --log-dir <dir> --port 3849 --port 3850 -- scripts/hermetic/unit-check.sh bun`.

## Python declared suites

A python project can declare its gate's suites in its `crucible.toml`, one
`[targets]` entry per suite, keyed `<tier>` or `<tier>/<label>`:

```toml
[targets.unit]
framework = "unittest"
start_dir = "tests/unit"

[targets."integration/api"]
framework = "pytest"
start_dir = "tests/integration/api"
pattern = "test_*.py"
```

- `framework` is `unittest` or `pytest`, the runner the suite runs under.
- `start_dir` is the directory discovery starts from, relative to the project.
- `pattern` is optional: the file name pattern. Without it the runner's own
  default applies.
- The tier is the key's first part: `unit`, `module`, `integration`, `e2e` or
  `bdd`.

`pre-merge-gate` runs each declared suite on its own, under its own runner, and
files it under its key's tier. `e2e` is not gated. `--suites` and `--scope`
choose among the declared suites. A project that declares none keeps its one
whole-suite gate.

Before anything runs, the gate refuses an entry, naming it, that has no
`start_dir`, a `start_dir` that is a file, a blank `pattern`, a framework no
stack runs, or a key that is not `<tier>` or `<tier>/<label>`. An entry naming
another stack's framework, or no framework, belongs to another stack and is
skipped.

The tier verbs (`unit`, `module`, `integration`, `e2e`, `bdd`) read the same
entries. With no `--start-dir`, a tier verb runs its own tier's entries:

- Each entry runs under its own framework, start dir and pattern, and is filed
  under the verb's tier. No coverage is measured.
- One entry answers in the single-run envelope.
- Several entries (`unit/fast`, `unit/slow`) run one by one, in the order
  `crucible.toml` declares them. They answer in one envelope with a `suites`
  row per entry, in the gate's row shape, and the envelope carries the gate's
  `scope: scoped`, since the verb ran one tier's suites. The envelope is not
  ok, and the exit is non-zero, when any entry fails.
- An entry at fault gets the gate's own refusal, before anything runs.
- With no entry for the tier, the verb refuses with `tier-run-undeclared`.

A stated `--start-dir` wins: the verb runs that directory and ignores the
entries. `--runner` or `--pattern` without `--start-dir` is a usage error.

## Scoped gates — `[gate.scope]` and `--scope`

`pre-merge-gate --scope` runs only the suites a change affects. Every client
takes it.

**The table.** A project declares `[gate.scope]` in its `crucible.toml`. Every
field is optional:

```toml
[gate.scope]
base = "develop"                 # the git ref a change is measured from (default)
full = ["pyproject.toml", ".github/**"]   # a change here runs the full gate
ignore = ["docs/**", "**/*.md"]          # a change here affects no suite

[gate.scope.suites]
"unit" = ["src/**", "tests/unit/**"]
"integration/api" = ["src/api/**", "tests/integration/api/**"]
```

- `suites` maps each declared suite name to the path globs that affect it.
- `full` lists globs that force the full gate. A `full` match wins over `ignore`.
- `ignore` lists globs of paths that affect no suite.
- `base` is the git ref the change is measured from, `develop` by default.

An unknown key, a field of the wrong shape, a blank glob, or a suite the project
does not declare or excludes from the gate is refused, naming the entry.

**Globs** are git-style and anchored at the repository root. `*` matches inside
one path segment, `**` any number of whole segments. So `*.md` matches top-level
files only, and `**/*.md` every markdown file. An absolute glob (`/src/**`) or one
ending in `/` (`docs/`) could never match a path, and is refused as malformed.

**What counts as a change.** Every path that differs between the working tree
and the merge base of `base` and `HEAD` (committed, staged or unstaged), plus the
untracked files git does not ignore.

**What runs.** When every changed path outside `ignore` selects a suite, the
gate is scoped: it runs only those suites, each on its own as its declared
target, filed under its own tier and without coverage. Otherwise the gate runs
in full, and `reason` says why:

| `reason` | When |
| --- | --- |
| `full-glob` | a changed path matches a `full` glob |
| `unmapped` | a changed path matches no suite and no `ignore` glob |
| `all-ignored` | every changed path matches an `ignore` glob |
| `no-narrowable-suite` | a rust, Maven or go gate has no table, and the project declares no gated suite of that stack |

**What the gate states.** A `--scope` gate's envelope and gate milestone carry
`scopeSelection`:

- `scope` — `scoped` or `full`;
- `reason` — null when scoped, else one of the reasons above;
- `base` — the ref the change was measured from;
- `changedPaths` — how many paths changed;
- `suites` — each selected suite, with the globs that selected it;
- `full` — the `full` globs that matched;
- `unmapped` — the paths no suite or `ignore` glob maps.

Without `--scope` the gate runs in full, as before. When the project declares
`[gate.scope]`, it also states `wouldScope`, the same answer `--scope` would
have given. When the change cannot be measured (git cannot run, say), it states
no `wouldScope` and says why on stderr. The board names both fields in
`/api/health` under `milestones.gate`.

**A CR closes on its scoped gate.** `cr-close` accepts a CR's passing gate
result, scoped or full: a passing `pre-merge-gate --scope` on its cycle closes
it, and a `--suites` re-run of the suites a gate failed counts after it. A
`--suites` re-run alone is no gate result. Every suite a gate ran from the CR's
first `--scope` or full gate on counts its latest result, and the refusal names
the suites still red. A red whole-suite entry ("the whole `<stack>` suite this
gate ran") is offered the full gate re-run, which records it again. No gate
records a red suite the project no longer declares, so the help names it as
such and offers `cr-close --accept-failing-gate` with a reason, last, after the
`--suites` re-run of the red suites still declared. A
CR with no gate result is refused, and its help offers
the scoped gate first. The full gate is the release's
(`pre-merge-gate --release`), not a CR's.

**Rust, Maven and go narrow by the build graph.** On these stacks `--scope`
needs no table. The client places each changed path in the unit that holds it
(a crate, a module or a package) and runs each selected suite narrowed to those
units and every unit that depends on them. With no table, every declared suite
of the stack is selected. With a table, it selects the suites, and its `full`
and `ignore` globs apply as usual. A changed path that no unit holds runs the
full gate with reason `unmapped`, unless `ignore` matches it.

- **rust** reads the crates from `cargo metadata` and runs each selected nextest
  profile with `-E 'rdeps(<crate>) | …'`. A crate at the workspace root holds
  only `src/`, `tests/`, `benches/`, `examples/` and `build.rs`, so a change to
  the root `Cargo.toml` or `Cargo.lock` runs the full gate.
- **Maven** reads the modules, nested ones included, from the root `pom.xml`, and
  runs each selected profile with `-pl <reached modules> -am`. The root `pom.xml`
  is in no module, so a change to it runs the full gate.
- **go** reads every module's packages and their imports, tests' imports
  included, from `go list`. A package holds the files of its own directory and
  of its `testdata/` subtree, but never `go.mod` or `go.sum`, so a change to
  either runs the full gate.

The answer then also carries `units`: each narrowed suite, mapped to its units,
each with the changed paths that led to it. Maven also names the modules the
reached ones depend on, which `-am` builds and tests too, in `upstream`, in the
same shape. A suite whose reached units hold no test of its kind runs whole, and
`ranWhole` names it with why.

The graph cannot see a test that spawns another unit's binary, fixtures read
across units, `build.rs`, `go:embed`, Maven resources, or config and CI files.
Cover those with `full` globs.

**Refusals.** `--scope` is refused before anything runs or posts:

- beside `--suites`, or beside `--release` (a release gate runs in full);
- with no `[gate.scope]` table, on a stack with no build graph;
- with an invalid table, or one that maps a suite the project does not declare
  or excludes from the gate;
- on a board whose `/api/health` does not state that it records a gate's scope;
- when git cannot be run to measure the change.

**Asking first — `scope`.** `<stack>-crucible.py scope [--project-dir DIR]`
answers what `pre-merge-gate --scope` would select for the current change, and
runs nothing: no test, lint, check or unit-check, no run opened, nothing filed
and no request sent to the board, so it takes no `--agent` and needs no cycle.
It reads the same `[gate.scope]` table, measures the change the same way and
goes through the gate's own selection, so its envelope (verb `scope`, `ok: true`,
exit 0) carries the very `scopeSelection` the gate would state, and its `help`
names `pre-merge-gate --scope` to run it. It is refused, `ok: false` and exit 1,
with the gate's own `error` and `help`, wherever the gate is refused before it
runs over the table (no table, an invalid one, a map naming a suite the project
cannot run). The refusals that exist only for filing (`--suites`, `--release`,
no cycle, a board that cannot record a scope) do not apply. Every client takes
it.

On the graph clients (go, rust, maven) `scope` reads the same dependency graph
the gate reads (`go list`, `cargo metadata`, the maven reactor), and its
`scopeSelection` carries the gate's `units`, and maven's `upstream`, for the
same change. Reading the graph and listing tests is reading, not running, so on
go and rust it may compile to list tests. It is refused with the gate's own
`error` and `help` when that graph cannot be read, with or without a table. A
suite the change narrows runs whole when the units it reaches hold no test of
its kind, and the gate says so under `ranWhole`:

- **go and rust:** `scope` decides it by the very listing the gate makes (`go
  list` and `go test -list`; `cargo nextest list -E <rdeps> -P <profile>`), one
  function both call, so its `ranWhole` is the gate's.
- **maven:** the gate learns it only by running the narrowed suite, so `scope`
  states no `ranWhole`. Instead it warns once per narrowed suite, `{code:
  "ran-whole-undecided", detail}`, the detail naming the suite and saying that
  maven decides whether a narrowed suite runs whole only by running it. `scope`
  takes `--maven-dir` beside `--project-dir`, as the gate does.

## Hermetic runs

Add `--hermetic` to any client's tier verb (`unit`, `module`, `integration`, `e2e`, `regression`, `bdd`), to `test`,
or to `pre-merge-gate`. The test runner then runs behind a tripwire, so a test that reaches the operator's board, home
or network turns the run red. Every client accepts the flag: python, bun, rust, mvn, arduino, go and eda.

The client itself stays outside the namespace, so it can still reach the board. Only the runner and the tripwire run
inside it, in the project's working tree:

- A new unprivileged user and network namespace (`unshare --map-current-user --keep-caps -n`). Only `lo` is up, so
  there is no external route. Every capability is dropped (`setpriv --ambient-caps -all --inh-caps -all
  --bounding-set -all --no-new-privs`).
- `HOME` is a fresh empty directory, and `DOCKER_HOST=unix:///nonexistent`.
- These variables are unset:
  - `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `XDG_STATE_HOME`;
  - the operator registry variables: `CRUCIBLE_PROJECT_KEY`, `CRUCIBLE_PROJECT_NAME`, `WORKFLOW_ORCHESTRATOR`,
    `SANDESH_PROJECT`, `SANDESH_ADDRESS`, `PROJECT_TOKEN`, `PROJECT_STACKS` and `KNOWLEDGE_CATEGORY`.
- The toolchain variables get the same defaults as the standalone CLI, applied before `HOME` is redirected. A value
  already set is kept:
  - `PLAYWRIGHT_BROWSERS_PATH`, `RUSTUP_HOME`, `CARGO_HOME` and `ARDUINO_DIRECTORIES_DATA` point at your original
    home's stores (`~/.cache/ms-playwright`, `~/.rustup`, `~/.cargo` and `~/.arduino15`);
  - `GOROOT` comes from `go env GOROOT` when `go` is on `PATH`;
  - `GOPATH`, `GOMODCACHE` and `GOCACHE` sit under the working tree's `.cache/test-suite`.
- The names in `[hermetic] allow_env` are passed through.
- Every other variable of the caller's environment is kept as it is. The wrap does not scrub the environment: it
  removes only the `XDG_*` and operator-registry names above and sets `HOME` and `DOCKER_HOST`, so a variable the
  caller sets reaches the runner.

**An eda tool's declared environment.** The eda client sets a tool table's `env` (`[eda.skidl] env` on the SKiDL
ERC scripts, `[eda.kicad] env` on kicad-cli; see "The eda declaration") over its child environment *before* the wrap,
which keeps it: a declared value reaches the run the same with and without `--hermetic`. Its protected names, the ones
the wrap sets or removes (`HOME`, `DOCKER_HOST`, `XDG_*`, the operator-registry names) among them, are refused at the
declaration. Under `--hermetic` the empty `HOME` hides KiCad's global library tables
(`~/.config/kicad/<version>/sym-lib-table` and `fp-lib-table`): a project's library tables belong beside its
`.kicad_pro`, where KiCad reads them as project-local tables. A declared symbol directory (`KICAD8_SYMBOL_DIR`) covers
SKiDL's own symbol search, not those tables.

**Tripwire ports.** The tripwire listens before the runner starts. It guards the union of these ports, with
duplicates removed:

1. the port in the project's `[client] url`;
2. the port in the install's `[client] url`;
3. the shipped `default_board_port`, 3849, from `[hermetic]` in the distribution's `clients/crucible.toml`;
4. every entry in the project's `[hermetic] tripwires`.

A bare port is guarded on both `127.0.0.1` and `[::1]`. A `"host:port"` entry guards that one socket. The tripwire
answers every connection `503`.

```toml
[hermetic]
tripwires = [5432, "127.0.0.1:6379"]   # optional: extra ports or "host:port" sockets
allow_env = ["MY_TOOLCHAIN_CACHE"]     # optional: extra variable names passed through
```

The table is read from the project's `crucible.toml`, else the install's. It is checked before anything runs. A
`crucible.toml` that does not parse is refused with an `error` naming the file. A malformed value is refused with an
`error` naming the file and the field. Malformed means:

- a `tripwires` entry that is not a port in `1..65535` or a `host:port`;
- an `allow_env` entry that is not a non-empty string;
- a `default_board_port` outside `1..65535`.

**Leak records.** Each connection the tripwire catches becomes a leak record. A record has these fields:

- `endpoint` and `port`;
- the `test` that was running, when the runner names it: Python `unittest` through `subtest_runner.py`. A pytest run
  sets its current test in-process, where the tripwire cannot read it, so a pytest hit falls back to `cmd` and `pid`;
- the `pid` and `cmd` of the connecting process;
- the first `request` line.

The run is filed with its own `leaks`: a later suite in the same invocation never inherits them. The board adds a
failing `tripwire` suite with one case per hit, so the run is red. The envelope carries `leaks`, reads `ok: false`,
and the client exits non-zero. A runner that crashed before it reported anything (for example a test module that
reached the board at import time) still has its hits filed: the run is filed on `/api/v2/runs/parsed` with no tests
of its own and its `leaks`.

**The gate.** Under `pre-merge-gate --hermetic`:

- `check` and `[lint]` run outside the namespace.
- `[unit-check]` runs inside it. A hit there stops the gate at `stage: unit-check`: the envelope reads `ok: false`,
  carries the `leaks`, and has the warning `unit-check-gate-abort`. No regression runs.
- Each test suite the gate runs, its own or a sibling client's, receives `--hermetic`. Each one files its own leaks.

**Linux only.** `--hermetic` needs Linux, `unshare`, `setpriv` and `ip` on `PATH`, and a kernel that allows
unprivileged user namespaces. On Ubuntu 24.04 and later that means
`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`. When any of these is missing, the client refuses
before it runs or files anything. The `ok: false` envelope names the cause and the fix. `--hermetic` is never ignored
silently. On Maven, `e2e --with-docker --hermetic` is refused before Docker starts.

**Without a board.** Run `python3 clients/_crucible_hermetic.py --log-dir <dir> [--port <p>…] -- <command…>`. It
exits 99 on a tripwire hit and 90–95 on a setup failure. Otherwise it exits with the command's own status. Its log is
in `<dir>/tripwire.log` (`scripts/hermetic/README.md`).

## Rust tier verbs

The rust client's `unit` and `integration` verbs run without any declaration. Nextest names the kind of every
test binary, and each verb selects its kinds with one `-E` element:

| Verb | Selection |
|---|---|
| `unit` | `kind(lib) \| kind(bin) \| kind(proc-macro)`: the crate's in-crate `#[test]` functions |
| `integration` | `kind(test)`: the crate's `tests/*.rs` targets |

- **`--filter X` narrows the selection.** The one element becomes `(<kinds>) & (X)`. The client never passes a
  second `-E`, because nextest would union it and widen the run.
- **`integration --test it`** runs that one target, and still passes `kind(test)`.
- **Cargo's target flags are not used.** `--tests` also builds the lib and bins in test mode, and `--lib` misses
  bin and proc-macro tests.

**A declaration wins.** A crate that declares `[profile.unit]` or `[profile.integration]` in `.config/nextest.toml`
runs `-P <tier>` with no kind filter: the profile is the selection. `--filter X` is then passed as `-E X`. An
explicit `--profile` against a declared tier is refused before anything runs, because a declared tier always runs
its declaration.

**The profile an undeclared tier runs**, resolved before anything runs, with or without `--agent`:

1. An explicit `--profile p`, when `.config/nextest.toml` declares `[profile.p]` or `p` is one of nextest's
   built-ins (`default`, `default-miri`). Any other `p` is refused, naming the `[profile.p]` line to add.
2. With no `--profile`, `ci` when `[profile.ci]` is declared.
3. Otherwise `default`. It is passed explicitly, so a `NEXTEST_PROFILE` in the environment changes nothing.

An `.config/nextest.toml` that does not parse is refused, naming the file. So is one that is not UTF-8, and one
whose `profile` key is not the `[profile]` table. It is never filed as a compile failure.
A project's `[targets.<profile>]` entry is checked against the profile the chain picked.

**Without a `default-filter`, nextest's built-in `default` profile runs everything the kind filter selects.** On a
crate with a docker tier in `tests/`, `integration` under `default` includes it. Declare `[profile.ci]` (or
`[profile.integration]`) with a `default-filter` that leaves the docker tier out.

**An empty selection is refused.** Before any run opens, the verb lists its selection with `cargo nextest list`.
When the list names no test the selection matches, and no `#[ignore]`d test the selection holds, the answer is
`ok: false` with code `tier-selection-empty`, naming the tier, the kind filter, any `--filter`, and the
`[profile.<tier>]` that would replace it. No run is opened and nothing is filed. Nextest lists an ignored test as
ignored even when `--filter` leaves it out, so a list whose only tests are ignored is followed by a second one
with `--run-ignored all`, which only decides whether the selection holds them. A tier whose only tests are
ignored is not refused, and nextest then answers "no tests to run". A list that fails to build is not an empty
selection: the run goes on and, with `--agent`, files the compile failure as before.

**`e2e`, `module` and `bdd` are declared-only.** Each runs `-P <tier>` when `[profile.<tier>]` is declared, and
answers `tier-run-undeclared` otherwise. `e2e` takes no `--profile`.

**Doctests run under no verb.** Nextest does not run them; run `cargo test --doc` yourself.

`test`, `regression` and `pre-merge-gate` keep `-P ci` (their `--profile` default), and still fail on a crate
with no `[profile.ci]`.

## Maven tier verbs

The maven client's tier verbs hand Maven the split its own plugins make: surefire runs `*Test`, failsafe runs
`*IT`. With no declared profile, each verb runs this:

| Verb | Argv | Files |
|---|---|---|
| `unit` | `mvn clean test`, plus `-Dtest=<pattern>` only with `--test` | surefire's reports |
| `module` | `mvn clean test -pl <m> [-am]`, from `--module <m>` | surefire's reports |
| `integration` | `mvn clean verify -Dtest='!*' -Dsurefire.failIfNoSpecifiedTests=false` | failsafe's reports |
| `e2e`, `bdd` | nothing: the verb answers `tier-run-undeclared` | nothing |

- **`integration` runs failsafe alone.** Surefire selects nothing, failsafe runs the integration tests, and
  failsafe's own `verify` decides the verdict. A `--system-prop` that sets `test` is refused before anything runs;
  use failsafe's own `it.test` to narrow it.
- **`module` needs a module.** With neither `--module` nor a declared `module` profile it answers
  `tier-run-undeclared`, and its help names both ways to run it.
- The user's Maven flags (`--module`, `--also-make` and so on) ride every argv.

**A declared profile wins.** A profile in the maven directory's `pom.xml` whose id is the tier takes that verb over:

| Verb | Argv |
|---|---|
| `unit`, `module` | `mvn clean test -P<tier>` |
| `integration`, `e2e`, `bdd` | `mvn clean verify -P<tier>` |

The profile decides what runs, so the run files every surefire and failsafe report it wrote, and `-Dtest='!*'` is
not added. `unit --test` and `module --module` still apply. `-P<tier>` turns off any `activeByDefault` profile: a
project that relies on one must list it inside the tier's profile, or activate it some other way.

A declared `e2e` keeps `--with-docker`, `--compose-file`, `--no-wait` and `--failsafe-only`. `e2e --failsafe-only`
runs `failsafe:integration-test failsafe:verify -Pe2e` without `clean`, and files only the failsafe reports written
after the run started.

**The `--profile` rule**, checked before anything runs on `unit`, `module`, `integration`, `e2e` and `bdd`:

- On a tier with a declared profile, any `--profile` is refused, naming the declared profile.
- On an undeclared tier, each id is refused, naming it, unless it is declared in a `pom.xml` under the maven
  directory (nothing under a `target/`, `node_modules/` or hidden directory counts) or in `~/.m2/settings.xml`.
- A comma list (`--profile a,b`) is checked id by id. An id written `?id` (optional), `!id` or `-id` (deactivated),
  or `+id` (activated) is passed to Maven unchecked. Write a leading `-` as `--profile=-id`, so the flag is not
  read as another option.
- A profile declared only in a parent POM outside the project is refused: declare it in the project, or pass
  `?id`.

`regression` and `pre-merge-gate` take any `--profile`, as before.

**An empty selection is refused.** Maven has no list step, so the check is made after Maven exits and before
anything is filed, with or without `--agent`. A selection is empty when Maven exits 0 and the reports the verb reads
hold no test case, or when Maven fails with surefire's or failsafe's "No tests matching pattern". The answer is
`ok: false` with code `tier-selection-empty`, and the exit is 1. On a project without failsafe, `integration` answers
empty, naming failsafe. With `--agent`, the opened run is aborted and its identity closed; no compile record is
filed and Maven is not run again. A run with no report whose console has no such message is still a build failure,
and files its compile record as before.

**`regression` and the gate are one run.** `regression` is one `mvn clean verify`, filed under `regression`. The
gate's maven leg is that one run with no profile, so its `suites[]` row for a declared profile says the profile was
not activated.

## Arduino tier verbs

The arduino client's tier verbs run a firmware project's tests by where they run. Each runs `make junit` in its own
place:

| Verb | Place | Tests |
|---|---|---|
| `unit` | `tests/native` | the native host tests |
| `integration` | `tests/sim` | the tests under a simulator |
| `e2e` | `tests/hil` | the tests on the board |
| `module`, `bdd` | none | a declared target only, else `tier-run-undeclared` |

**A declared target wins.** A declaration is a `junit-<tier>:` rule in a Makefile. It runs in place of `make junit`
and is filed under the verb's tier.

- **Without `--dir`:** the client reads `tests/native/Makefile`. When `junit-<tier>` is declared there, it runs
  there. Otherwise the verb runs `make junit` in its place.
- **With `--dir`:** only that directory's Makefile is read. `junit-<tier>` runs if it is declared there, otherwise
  `make junit` runs there.
- `unit --tests` and `unit --name` reach `make` as `TESTS` and `TEST_NAME`, under a declared `junit-unit` as well.
  `TESTS` and `TEST_NAME` set in the shell never reach `make` on any verb.

**Nothing to run is refused.** `integration` with no `junit-integration` and no `tests/sim/Makefile`, `e2e` with no
`junit-e2e` and no `tests/hil/Makefile`, and `module` or `bdd` with no declaration answer `ok: false` with code
`tier-run-undeclared` and exit 1. Nothing runs and nothing reaches the board. For `integration` and `e2e` the help
names both ways out: declare `junit-<tier>` in `tests/native/Makefile`, or add the place's Makefile. For `module`
and `bdd`, which have no place, it names the `junit-<tier>` declaration in the Makefile under `--dir` (default
`tests/native`). Either refusal lists the tier verbs that run on this project. `unit` always has its place.

**A run in which no case ran is refused.** On `unit`, `integration` and `e2e`, a run whose reports hold no case, or
only skipped cases, answers `ok: false` with code `tier-selection-empty` and exit 1, with or without `--agent`. No
board or simulator may have answered. Nothing is filed; with `--agent`, the opened run is aborted and its identity
closed. A narrowed `unit` run that matched nothing is refused the same way. A run with at least one case run is filed,
whatever else was skipped. `test` and `regression` still file a run that found no case.

**`regression` and the gate are unchanged.** `regression` runs `make junit` once under `--dir` (default
`tests/native`). `pre-merge-gate` composes the targets declared in the Makefile under its own `--dir`, as before: a
declared `junit-integration` joins it, and a declared `junit-e2e` is excluded. A place found only by convention
(`tests/sim`, `tests/hil`) never joins the gate.

**The stream key.** A declared target's `[targets.*]` key in `crucible.toml` is `<dir>/junit-<tier>`, the directory
it runs in joined by `/` to the target, as `tests/native/junit-integration`. A run in a place is keyed by that place,
as `tests/sim/junit`.

## EDA tier verbs

The eda client, `eda-crucible.py`, runs an electronics project's pytest gates and files each run under the
`eda-pytest` framework.

**The declaration.** A tier is declared by its eda entries in the project dir's `crucible.toml`. An entry is a
`[targets."<tier>"]` or `[targets."<tier>/<label>"]` table with `framework = "eda-pytest"` and `paths`, a non-empty
list of paths relative to the project dir, each optionally followed by `::<node id>`:

```toml
[targets."unit"]
framework = "eda-pytest"
paths = ["tests/unit"]

[targets."integration/sim"]
framework = "eda-pytest"
paths = ["tests/sim"]
```

Each entry is its own pytest run, in key order; `--entry <key>` runs one. A tier with no entry is refused. The project
dir is `--project-dir`, else `EDA_CRUCIBLE_PROJECT_DIR`, else the git repo of the working directory, else the working
directory. A project whose eda work lives in a sub-project (`hardware/`) names it with `--project-dir hardware`; the
key is then read from `hardware/.env` only.

**The interpreter.** Every eda child runs in the project's interpreter, never the client's: `--python`, else
`EDA_CRUCIBLE_PYTHON`, else `[eda] python` in `crucible.toml` (relative to the project dir). The interpreter is the
verb's requirement: a verb that runs it (`test`, the tier verbs, `regression`, `check`, `pre-merge-gate`) is refused
when none of the three names one, naming the three, and the refusal posts nothing: no run and, on `pre-merge-gate`, no
outcome milestone. That is the rule on every client: a gate refused before any of its suites ran records no outcome
milestone, so `cr-close` finds no result for it. A gate whose step or suite ran keeps its milestone.
No interpreter is ever substituted: a `<project-dir>/.venv/bin/python` is never used unless one of
the three names it, and neither is the client's own. When an `eda-pytest` entry runs, the chosen interpreter must
import pytest, or the verb is refused; a project of only `eda-gate` entries (below) needs no pytest. `drc` (below)
spawns no interpreter and needs none, and so does a gate that runs no check stage and no suite (a drc-only project).
A tier verb, `regression` or the gate whose entries are all ngspice decks ("ngspice decks" below) needs none either:
an interpreter is required only when an entry the verb runs spawns one, so a tier that mixes a pytest entry and a
deck is still refused with none.

```toml
[eda]
python = ".venv/bin/python"
```

**The venv's tools come first.** When the interpreter sits in a venv (the parent of its directory, unresolved, holds
`pyvenv.cfg`), every eda child (pytest, gate scripts, SKiDL scripts, kicad-cli, ngspice, the perfboard ingest and the probes) runs with
that venv's `bin/` first on `PATH`, so a tool installed both in the venv and elsewhere on `PATH` resolves to the
venv's. An interpreter in no venv leaves `PATH` as it is. `--hermetic` keeps the rule. Every child also runs headless
(`QT_QPA_PLATFORM=offscreen`, no `DISPLAY`, no `WAYLAND_DISPLAY`); there is no field for it.

### The eda declaration — capabilities and tool tables

Beside its `[targets]` entries, an eda project maps each capability it uses to the tool that provides it in
`[eda.traits]`, and declares each tool's settings in that tool's own table. The capability decides what the client
runs; the table holds the tool's settings.

| Capability → tool | Tool table | What the client runs |
|---|---|---|
| `netlist = "skidl"` | `[eda.skidl] scripts`, `netlists` | `check`, and the gate's check stage ("SKiDL ERC" below) |
| `layout = "perfboard"` | `[[eda.perfboard.boards]]` | one `module/layout/<stem>` entry per board ("Gating a Perfboard Studio layout" below) |
| `drc = "kicad"` | `[eda.kicad] pcb`, `sch` | `drc`, and the gate's drc stage ("KiCad DRC and ERC" below) |
| `sim = "ngspice"` | `[[eda.ngspice.decks]]` | one `integration/sim/<stem>` entry per deck ("ngspice decks" below) |
| no capability | — | no verb step, no gate stage, no warning |

A full declaration for a perfboard project, which uses SKiDL for its netlist and Perfboard Studio for its layout:

```toml
[eda]
python = ".venv/bin/python"

[eda.traits]
netlist = "skidl"
layout = "perfboard"

[eda.skidl]
scripts = ["boards/controller/board.py"]
netlists = ["boards/controller/board.net"]

[[eda.perfboard.boards]]
document = "boards/controller/controller.perf"
results = "boards/controller/results"
height_limit_mm = 21.6
netlist = "boards/controller/board.net"

[targets."unit"]
framework = "eda-pytest"
paths = ["tests/unit"]

[targets."integration/net"]
framework = "eda-gate"
script = "boards/controller/check_nets.py"
stream = { codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }
```

Every refusal below is made when the declaration is read, before anything is posted, and names the file and the field.

- **The vocabulary.** `netlist` (`skidl`), `layout` (`perfboard`), `drc` (`kicad`) and `sim` (`ngspice`). An unknown
  capability, or a tool its capability does not list (`drc = "perfboard"`), is refused naming the vocabulary:
  `netlist (skidl), layout (perfboard), drc (kicad), sim (ngspice)`. `[eda.traits]` is optional:
  a project with no traits runs its `[targets]` entries and nothing else. pytest entries and gate scripts need no
  capability.
- **The agreement.** A trait and its tool table are declared together. `netlist = "skidl"` with no `[eda.skidl]`, or
  one without `scripts`, is refused naming `[eda.skidl] scripts`; `layout = "perfboard"` with no board (or
  `boards = []`) is refused naming `[[eda.perfboard.boards]]`; `drc = "kicad"` with no `[eda.kicad]`, or one whose
  `pcb` and `sch` are both missing or empty, is refused naming `pcb` and `sch`; `sim = "ngspice"` with no
  `[eda.ngspice]`, or one with no deck (or `decks = []`), is refused naming `[[eda.ngspice.decks]]`. An `[eda.skidl]`,
  `[eda.perfboard]`, `[eda.kicad]` or `[eda.ngspice]` that no trait names is refused, naming the trait to add to
  `[eda.traits]`.
- **The KiCad files.** `[eda.kicad] pcb` is a list of `.kicad_pcb` files and `sch` a list of `.kicad_sch` files, each
  relative to the project dir or absolute; at least one of the two is a non-empty list. A missing file, a wrong
  suffix or a value that is not a list is refused naming the field. `env` (below) names no file, so an `[eda.kicad]`
  holding only `env` is still refused naming `pcb` and `sch`.
- **A tool's environment.** `[eda.skidl]`, `[eda.kicad]` and `[eda.ngspice]` each accept an optional `env`, a table of names to string
  values. A name matches `[A-Za-z_][A-Za-z0-9_]*`. A value is read literally: no `~`, no `$VAR` and no resolution
  against the project dir, since a value is not always a path; an empty string is allowed and reaches the run empty.
  Each name is set over the client's own child environment on that tool's runs only: `[eda.skidl] env` on every
  script `check` and the gate's check stage run, `[eda.kicad] env` on every kicad-cli run of `drc` and the gate's drc
  stage, `[eda.ngspice] env` on every ngspice run of a deck. A declared value wins over the same name in the caller's environment, and it is set before the hermetic
  wrap, which keeps it ("Hermetic runs" above). No other child gets it: an `eda-pytest` run, an `eda-gate` script and
  the perfboard ingest run as before, so a gate script or test that needs the variable sets it itself. Refused,
  naming the file, the table, `env` and the name: `env` that is not a table, a name off the pattern (empty, holding
  `=`, starting with a digit), a value that is not a string (a number, a boolean, a table), and a protected name. The
  protected names would behave differently with and without `--hermetic`, or break the client: `PATH`, `HOME`,
  `DOCKER_HOST`, `XDG_*`, `LD_*`, `PYTHON*`, `CRUCIBLE_*`, `HERMETIC_*`, `EDA_CRUCIBLE_*`, `QT_QPA_PLATFORM`,
  `DISPLAY`, `WAYLAND_DISPLAY`, `SANDESH_PROJECT`, `SANDESH_ADDRESS`, `WORKFLOW_ORCHESTRATOR`, `PROJECT_TOKEN`,
  `PROJECT_STACKS` and `KNOWLEDGE_CATEGORY` (an entry ending in `*` is a prefix). An absolute path in a value is
  host-specific: a project shared across hosts declares a path every host has, or leaves the variable to each host's
  caller. SKiDL resolves KiCad's standard symbols through `KICAD8_SYMBOL_DIR`:

  ```toml
  [eda.skidl]
  scripts = ["boards/controller/board.py"]
  env = { KICAD8_SYMBOL_DIR = "/usr/share/kicad/symbols" }
  ```

- **Closed tables.** Each table refuses a key it does not list, naming the keys it accepts: `[eda]` accepts `python`,
  `traits`, `skidl`, `perfboard`, `kicad` and `ngspice`; `[eda.traits]` its capabilities; `[eda.skidl]` `scripts`,
  `env` and `netlists`; `[eda.perfboard]` `boards`; `[eda.kicad]` `pcb`, `sch` and `env`; `[eda.ngspice]` `decks` and
  `env`; each board `document`, `results`, `height_limit_mm` and `netlist`; each deck `deck` and `meas`; and each
  bound `min` and `max`.
- **The netlists.** `[eda.skidl] netlists` (optional) is a non-empty list of the `.net` files the scripts write, and a
  board's `netlist` (optional) the `.net` file its layout was imported from; each is relative to the project dir or
  absolute and must be an existing `.net` file. A missing file, a wrong suffix, an empty list or a `netlists` that
  is not a list is refused naming the field. A board's `netlist` need not be listed in `netlists`, and two boards
  may share one. An `eda-pytest` or `eda-gate` entry refuses `netlist`, as it refuses every board field.
- **Retired.** `[eda] erc` is refused at any value, naming its new home: `[eda.skidl] scripts`, with
  `netlist = "skidl"` in `[eda.traits]`. A `[targets]` entry of framework `eda-perfboard` is refused at any content,
  naming its new home: a `[[eda.perfboard.boards]]` table, with `layout = "perfboard"` in `[eda.traits]`.
  `eda-perfboard` stays reserved to eda, so the rust, arduino and maven readers still skip such an entry.
- **The schema.** `crucible-declaration.schema.json` states this declaration: the `[eda]` stack table and
  its `tables` (the `traits` capability `map`, `skidl` with `scripts`, `env` and `netlists`, `perfboard` with its
  `boards` array of tables, each board's `netlist` among its fields, `kicad` with `pcb`, `sch` and `env`, and
  `ngspice` with its `decks` array of tables, each deck's `deck` and `meas` bounds, and `env`, each
  `env` in the `mapping` form), each tool
  table's `named_by` agreement, the `retired` fields and framework, and which tables are `closed`.

**SKIP.** A test that cannot run yet calls `pytest.skip`. The board files it as `pending`. A run whose filed tests
are all pending has the verdict `skip` and a `tier-skipped` warning naming its tier, and exits 0. The envelope lists
the skipped tests with their reasons in `skipped[]`, at most 20, and counts the rest in `skippedNotListed`.

**`pending` against `skipped[]`.** The two can differ:

- a module-level skip and an xfail count in `pending`, but are not listed in `skipped[]`;
- the `tier-skipped` count includes xfails.

The skip reasons are read from pytest's `-v` console. A `PYTEST_ADDOPTS=-q` in the environment takes those lines away,
so every listed skip's `reason` is `null`.

### The gate helper — `crucible-gate`

An electronics project's gates are often standalone scripts rather than pytest. `crucible-gate` (import name
`crucible_gate`) is the helper such a script calls to report each check it makes. It is stdlib-only and needs Python
3.12 or later.

**Where it is.** `crucible-axi install`'s `fleet` stage builds it as
`<target-dir>/wheels/crucible_gate-<version>-py3-none-any.whl`, beside `clients/`. `<version>` is the install's own version. The directory keeps exactly one gate wheel: an upgrade
removes the old one, and a re-install with nothing changed leaves the wheel alone. The manifest,
`<target-dir>/crucible-clients.json`, lists it under `gate_helper` as `{path, version}`; its `version` is the
manifest's own.

**Installing it.** Install it into the project's own venv from the path in `gate_helper.path`, with the commands in
the README's [EDA projects](../README.md#eda-projects) section. Re-install it after each Crucible upgrade. Do not pin the wheel by its path in `requirements.txt` or
`pyproject.toml`: the path is one machine's install, and the file name changes with every version.

**The API.**

- `API_VERSION` — a positive integer, now `1`. It changes only when the API does; a different `__version__` is not a
  different API.
- `__version__` — the installed distribution's version, or `"0+unknown"` when the module runs uninstalled.
- `check(name, ok, detail=None, *, suite=None, steps=None)` — one check: `ok` passes it; otherwise it fails with the
  message `detail`, or `name` when there is no detail. `suite` defaults to the script's file name. Each item of
  `steps` is `(name, ok[, detail])`; a failing step is recorded with its message, but does not by itself fail the
  check — `ok` decides it.
- `skip(name, reason)` — a check that did not run, recorded as `pending` with `reason` as its message.
- A `name`, `detail`, `reason`, `suite` or step name that is not a string (where one is given) raises `TypeError`
  before anything is written or printed.

```python
from crucible_gate import check, skip

check("rowA", True)
check("rowB", False, "U4 B3 unconnected")
skip("bench", "not populated")
```

**By hand.** Every call prints one line on stdout: `PASS <name>`, `FAIL <name>: <detail or name>` or
`SKIP <name>: <reason>`. With `CRUCIBLE_STREAM` unset that is all it does, so a script runs by hand exactly as before.
With `CRUCIBLE_STREAM` naming a file, each call also writes and flushes one `crucible-events` line to it: a `run-start`
before the first check, one `test-end` per check or skip, and a `run-end` with the counts at exit. A script that
checks nothing writes nothing. The module removes `CRUCIBLE_STREAM` from its environment once it has opened the
file, so a child process the script starts never writes into it. A stream that cannot be written is reported once on
stderr; the checks still print and still decide the exit.

**The exit.** When any check failed, or an exception escaped the script, the module flushes stdout, stderr and the
stream and ends the process with `os._exit(1)`: the script exits 1, whatever status it would otherwise have had.
Because `os._exit` ends the process at once, exit handlers the script registered before importing `crucible_gate` do
not run: exit handlers run newest first, so those come after the module's. When every check passed and nothing
escaped, the script's own exit status stands.

When the module's exit hook does not end the process, those earlier handlers do run, after it. A `check` or `skip`
one of them makes is too late for the run: it still prints its line, but it is not streamed, does not count, and does
not decide the exit; the first such call is reported once on stderr. Make every check before the script ends, or
import `crucible_gate` before registering a handler that checks.

### Running a gate script — `eda-gate`

**The declaration.** A gate script is an eda entry of its own, keyed like an `eda-pytest` one, with
`framework = "eda-gate"`:

```toml
[targets."integration/net"]
framework = "eda-gate"
script = "boards/controller/check_nets.py"
stream = { codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }
```

- `script` is required: an existing `.py` file, relative to the project dir or absolute.
- `stream` is required, exactly `{ codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }`.
- An `eda-gate` entry refuses `paths`, `junit`, `console` and `coverage`; an `eda-pytest` entry refuses `script` and
  `stream`.

**How it runs.** Each `eda-gate` entry is one run, opened under its tier with framework `eda-gate` before the script
starts. The client runs `<interpreter> <script>`:

- **in the script's own directory**, not the project dir. A script that reads files beside it resolves them from
  `__file__` (`pathlib.Path(__file__).resolve().parent / "netlist.net"`), so it reads the same files by hand and
  under the client;
- **headless**: `QT_QPA_PLATFORM=offscreen`, with `DISPLAY` and `WAYLAND_DISPLAY` unset;
- with **`CRUCIBLE_STREAM`** naming a fresh stream file in the run's reports dir, which the client relays to the run;
- through `--hermetic` when asked.

A script that streamed its checks is filed from the stream; one that wrote no event and exited non-zero is filed as a
compile record carrying its output; one that wrote no event and exited 0 is aborted as having run nothing. A SIGTERM to
the client while the script runs aborts the run, keeping the checks it streamed, and exits 143. The envelope states
`gateHelper: {apiVersion, version}`, the `verdict`, and `skipped[]` with each skip's reason read from the stream.

**The `API_VERSION` refusal.** Before any run opens, the client probes `crucible_gate` in the interpreter, headless
and with a timeout. An interpreter that cannot import it, or whose `API_VERSION` is not the client's own, is refused
with `ok: false` and nothing posted. The help names the install commands the README's [EDA
projects](../README.md#eda-projects) section shows, with `<wheel>` read from the manifest's
`gate_helper.path` (with no manifest, the one wheel in `<target-dir>/wheels/`; with neither, `crucible-axi install`
first).

A board whose health lists no `crucible-events` under `codecs.stream` is refused the same way, naming the codec.

**No pytest needed.** pytest is probed only when an `eda-pytest` entry runs. A project of only `eda-gate` entries needs
an interpreter with `crucible_gate`, not pytest, for its tier verbs, `regression` and the gate.

**Tiers, `regression` and the gate.**

- A tier verb runs each of its entries, `eda-pytest` or `eda-gate`, as its own run, in key order; `--entry` runs one.
- `regression` files the pytest union run over every `eda-pytest` entry's paths (only when one exists), keyed
  `regression` in `entries[]`, plus one run per `eda-gate` entry, keyed by its entry. All are filed under
  `regression`, and the envelope sums their counts.
- `pre-merge-gate` runs each `eda-gate` entry as its own suite, as its tier verb runs it, with a row of its own;
  `--suites` scopes it and `e2e` entries are excluded, as for `eda-pytest` entries.

### Capturing a Perfboard Studio layout — `crucible_gate.perfboard`

A Perfboard Studio layout's checks are the tools of its MCP server, `perfboard-studio-mcp`. An agent cannot copy a
tool's JSON answer into a file exactly, and a gate cannot depend on a session open on a desk, so one command captures
the answers into result files that are committed beside the `.perf`. The `crucible-gate` wheel carries it as the
module `crucible_gate.perfboard`; install the wheel as above, then run it in the project venv:

```sh
python -m crucible_gate.perfboard capture <document> <results> [--height-limit-mm N] [--agent ID] [--project-dir DIR] [--netlist NET]
```

- `--project-dir` defaults to the working directory; `<document>` (the `.perf`) and `<results>` (the results dir) are
  relative to it unless absolute.
- `--height-limit-mm` is the limit `check_heights` uses, set through `set_height_limit` first; without it the
  document's own limit stands.
- `--agent` names who captured; it defaults to `$CRUCIBLE_AGENT_ID`, else `null`.
- `--netlist` names the `.net` file the layout was imported from (a board's `netlist`), relative to the project dir
  unless absolute; it adds the netlist import below.

**How it runs.** It hashes the document, then starts `perfboard-studio-mcp` (beside the venv interpreter, then on
`PATH`) in the project dir, over stdio, headless: `QT_QPA_PLATFORM=offscreen`, with `DISPLAY` and `WAYLAND_DISPLAY` removed. It speaks MCP
through a small built-in stdio JSON-RPC client, standard library only, so no `mcp` SDK is needed and it runs on a bare
Python 3.12. It runs MCP's `initialize` handshake, pinning the protocol version it asks for and refusing an answer it
cannot accept, then calls `open_document` with the document's project-relative path, `run_lvs`, `run_drc`, `run_erc`
and `check_heights`, in that order. A `set_height_limit` that does not answer `ok: true` ends the capture. The
server is shut down in every case. It prints one line per tool, then the results dir.

**The netlist import.** With `--netlist`, the netlist is read and reduced to its canonical form and digest ("SKiDL
ERC" below) before the server starts; a netlist it cannot read, or one that is not a KiCad netlist, exits 2 naming
it. Once the five answers are in, the capture calls `get_nets` (the document's nets), `import_netlist` with the
netlist's project-relative path on the open document, and `get_nets` again, and **never saves the document**: the
`.perf` on disk keeps its bytes, and a crash mid-capture leaves it untouched. Because DRC, ERC and the heights are
captured first, the import cannot change what they read. The two answers are compared as net name → set of
`REF.PIN`, pin for pin (Perfboard Studio renumbers some parts' pins itself, so the comparison is between its own
answers), into a sixth file, `netlist_import.json`, whose `tool` is `import_netlist` and whose `result` is
`{"matches", "missing", "extra", "changed"}`: `missing` names the nets only the netlist holds, `extra` those only
the document held, `changed` those both hold with other pins, each sorted, and `matches` is true when all three
are empty. Importing and saving the netlist into the `.perf` stays the designer's step, through Perfboard Studio.

**The result files.** Five files, `<results>/<tool>.json`: `open_document.json`, `run_lvs.json`, `run_drc.json`,
`run_erc.json` and `check_heights.json`, and with `--netlist` the sixth, `netlist_import.json`. Each is a JSON object
with sorted keys and a trailing newline:

- `format`: `"crucible-perfboard-result/2"`;
- `tool`, and `arguments`, the call's arguments (`{"path": …}`, relative to the project dir, or the height limit);
- `perfboard_studio_version`: the server's `serverInfo.version` from `initialize`, else, when `serverInfo` states
  none, the `status.version` of `open_document`'s answer; `null` when the server states neither;
- `document`, relative to the project dir, and `document_sha256`, the hex digest of its bytes;
- `netlist`, relative to the project dir, and `netlist_digest`, the digest of its canonical form; both are always
  present, `null` without `--netlist`;
- `netlist_tool`: the tool string the netlist's header states (`(design (tool "…"))`), verbatim — `"SKiDL (3.0.0)"`,
  or `"Eeschema 8.0.4"` for a KiCad netlist; `null` without `--netlist`. It is a record only: it is read apart from
  the canonical form, so it never moves `netlist_digest`, and neither the capture nor the ingest ever warns on it;
- `captured_at` (ISO-8601 UTC) and `captured_by`;
- `result`: the tool's answer, verbatim (the comparison, for `netlist_import.json`).

A re-capture of an unchanged board, from this checkout or another, differs only in `captured_at` and `captured_by`.
`netlist_tool` is an optional key of format `/2`: a `/2` capture made before it was recorded holds no `netlist_tool`,
is read as `null`, and gates exactly as before, so the format stays `/2`.

**A server that is not the interpreter's own.** When the running server's `serverInfo.version` differs from the
capture interpreter's own installed `perfboard-studio` (compared as plain strings), the capture says so on stderr,
naming both versions — the split that lets a `perfboard-studio-mcp` on `PATH` capture what the venv's install would
judge. It is a notice: the files still record the server's version, every file is still written and the capture
still exits 0. Equal versions, and an interpreter with no `perfboard-studio` installed, are silent.

**Format `/2` replaces `/1`:** the ingest fails a `/1` file as any other format, so every board is re-captured once
after the upgrade, with `--netlist` when it declares one. The files are written to a temporary directory beside `<results>`; the earlier results dir is moved aside, the
new one renamed into its place and the earlier one then removed. A failed capture never leaves a mixed set: an
earlier results dir stays as it was. The results dir takes the umask's usual directory mode.

**The exit.**

| Exit | When |
|---|---|
| 0 | the five files (six with `--netlist`) are written |
| 2 | the document or the netlist is missing or unreadable, or the netlist is not a KiCad netlist, naming it; or an unknown sub-command |
| 3 | `open_document` does not answer `ok: true`, naming its message; no file is written |
| 5 | the server cannot be found or started, answers an incompatible protocol version, errors on a tool call (`import_netlist` among them), refuses the import (`import_netlist` not `ok: true`, naming its `description`; no file is written), answers `get_nets` with something other than nets, refuses the height limit (`set_height_limit` not `ok: true`), or exits or stops answering mid-call, naming the tool; or the results dir cannot be written, naming it |

**Who runs it.** The board designer and FIX run it after any layout change and commit the results with the change.
VERIFY never re-captures, and no client verb captures. A declared `[[eda.perfboard.boards]]` board gates the committed
results, reading them into board-visible checks (below).

### Gating a Perfboard Studio layout — `layout = "perfboard"`

**The declaration.** A project maps `layout = "perfboard"` in `[eda.traits]` and declares each board as one
`[[eda.perfboard.boards]]` table:

```toml
[eda.traits]
layout = "perfboard"

[[eda.perfboard.boards]]
document = "boards/controller/controller.perf"
results = "boards/controller/results"
height_limit_mm = 21.6

[[eda.perfboard.boards]]
document = "boards/display/display.perf"
results = "boards/display/results"
```

- `document` is required: an existing `.perf` file, relative to the project dir or absolute.
- `results` is required: a directory, relative to the project dir or absolute, which may not exist yet.
- `height_limit_mm` is optional: a number above 0.
- `netlist` is optional: an existing `.net` file, relative to the project dir or absolute, the netlist the layout was
  imported from ("A board's netlist" below). A board without one (nets drawn by hand) keeps the seven checks as they
  were and gets no netlist check.
- A board is closed: any other key is refused, naming `document`, `results`, `height_limit_mm` and `netlist`.
- **Each board is an eda entry keyed `module/layout/<stem>`**, `<stem>` the document's file name without `.perf`: the
  two boards above are `module/layout/controller` and `module/layout/display`. Two boards whose documents share a file
  name, and a board whose key equals a `[targets]` key, are refused naming both.
- An `eda-pytest` or `eda-gate` entry refuses `document`, `results`, `height_limit_mm` and `netlist`: only a board
  takes them.
- A `[targets]` entry of framework `eda-perfboard` is retired: it is refused naming `[[eda.perfboard.boards]]` and
  `layout = "perfboard"`.

Each refusal names the table, the field and the file, before anything is posted.

**How it runs.** Each board is one run, opened under the tier `module` with framework `eda-perfboard`, so a layout's
run history continues on the board. The client runs, in the project dir with absolute arguments,

```sh
<interpreter> -m crucible_gate.perfboard ingest --document <document> --results <results> [--height-limit-mm N] [--netlist <netlist>]
```

(`--netlist` only when the board declares one) headless, with `CRUCIBLE_STREAM` set and relayed as a gate script's
is. Before any run opens, the client probes `crucible_gate` as for an `eda-gate` entry and, second, that
`crucible_gate.perfboard` imports; an interpreter whose `crucible-gate` lacks it is refused with the same install
help, nothing posted. For every board, with or without `netlist`, the probe also reads the module's result format,
compared with the client's by equality: one that is not `crucible-perfboard-result/2` is refused before any post, so
that wheel's ingest never runs, naming the format it reads ("the interpreter's crucible_gate.perfboard reads result
format crucible-perfboard-result/1, not crucible-perfboard-result/2, the one this client reads; install the
crucible_gate wheel this client ships; nothing was run"); a module stating no `RESULT_FORMAT` is refused saying it
"states no result format", and a probe answer that cannot be read is refused saying so ("answered the result format
probe with a line this client cannot read … so the result format it reads is unknown"), each with the install help's
pip and uv lines. **No MCP runs at gate time:** the
ingest reads the committed result files only and starts no `perfboard-studio-mcp`.

**The checks.** The ingest files seven checks, in this order:

| Check | Source | Passes when |
|---|---|---|
| `lvs-matches-schematic` | `run_lvs` | `matches_schematic` is true; the failure names the matched and schematic net counts and the first 10 issues |
| `lvs-no-opens` | `run_lvs` | `opens` is 0 |
| `lvs-no-shorts` | `run_lvs` | `shorts` is 0 |
| `lvs-no-floating-copper` | `run_lvs` | no issue is a `floating-conductor` |
| `drc-no-errors` | `run_drc` | `errors` is 0; the failure names each error's rule, message and holes |
| `erc-no-errors` | `run_erc` | `errors` is 0 |
| `heights-under-limit` | `check_heights` | nothing is over the limit, no footprint is of unknown height, and `tallest_mm` is at most the declared `height_limit_mm` |

**DRC warnings never fail.** Each DRC warning is recorded as a passing step of `drc-no-errors`, named by its rule and
message.

**The Perfboard Studio version.** The ingest compares each `run_lvs.json`'s `perfboard_studio_version` with the
installed `perfboard-studio` distribution's version, as plain strings: it never calls one newer or older. When they
differ, `lvs-matches-schematic` carries one passing step naming the captured version, the installed version and the
re-capture command; when the capture recorded no version (`null`), the step says so and names the re-capture, whatever
is installed. The step never changes a verdict, never attaches to `drc-no-errors`, and the run still reports seven
checks. Equal versions are silent, and so is an interpreter with no `perfboard-studio` installed (the usual CI
case): there is nothing to compare. SKiDL is never compared: `netlist_tool` is recorded only, never a step or a
warning, since the circuit digest already proves the circuit.

**The height-limit rule.** When the board declares `height_limit_mm`, the results must have been captured with the
same limit (`check_heights.json`'s `arguments`). A capture made with none, or with another limit, fails
`heights-under-limit`, naming both.

**Missing or stale results fail; they are never SKIP.** Freshness is checked before any check. A declared layout that
was never captured is undone, not unrunnable:

- no results dir: all seven checks fail with "no captured results; run `python -m crucible_gate.perfboard capture
  <document> <results>`";
- a missing `<tool>.json`: the checks that read it fail, naming the file and the same capture command;
- a `document_sha256` that differs from the committed `.perf`: that file's checks fail as stale, naming both digests
  and the capture command to re-run;
- a `format` other than `crucible-perfboard-result/2` (a `/1` capture among them), a file that does not parse, or a
  missing key: that file's checks fail, naming the file (and the key) and the re-capture.

**A board's netlist.** When the board declares `netlist`, the ingest reads it, reduces it to its canonical form and
digest ("SKiDL ERC" below), and checks every result file against it:

- **a changed netlist:** a file captured with no netlist, from another netlist path, or with another
  `netlist_digest` than the netlist holds now is stale, so all seven checks fail, each naming the netlist and both
  fixes: re-import the netlist into the document through Perfboard Studio and save it, then re-capture with
  `python -m crucible_gate.perfboard capture <document> <results> [--height-limit-mm N] --netlist <netlist>`. A
  comment-only change to the `.net` keeps its digest and passes;
- **an import mismatch:** `lvs-matches-schematic` also reads `netlist_import.json`. When it records
  `matches: false` (the netlist was regenerated but never re-imported), that check fails, "the document's nets do
  not match the netlist … (missing: …; extra: …; changed: …)", naming the re-import; a missing or stale
  `netlist_import.json` fails it too. The count stays at seven checks;
- **the parts:** `lvs-matches-schematic` also compares the committed `.perf` document's parts with the netlist's
  components. A part the netlist names that the document lacks, holds but leaves unplaced, or holds at another value
  fails it, naming the part (and both values) and the edit that fixes it in Perfboard Studio — add and place the part,
  set its value to the netlist's — then the re-capture; a re-import is not offered for it, since nothing shows a
  re-import adds a part on no net or sets a value. A `ref` the document holds more than once fails it too, naming
  it. A part missing and on a differing net is reported in the same one failure, the re-capture named once. A part the netlist does not name is a passing step naming it. Values compare as plain
  strings (`1k` is not `1000`), and footprints, `lib` and `part` are not compared. It reads the `.perf`, not a
  result file, so the result format stays `/2` and no capture needs re-making;
- a netlist the ingest cannot read, or one that is not a KiCad netlist, fails all seven checks, naming it.

A board without a netlist runs the ingest without `--netlist`, and its checks are as before. It gets no netlist
check even over results captured with one: their `netlist_import.json` is not read, even one that records
`matches: false`, so dropping a board's `netlist` drops its netlist check.

The exit and envelope are a gate script's: `verdict`, `skipped[]` and the `tier-skipped` warning. A perfboard run's
envelope also states `tools: {perfboardStudio, skidl}`, the versions of `perfboard-studio` and `skidl` installed in the
interpreter (each `null` when absent), read by the same probe of `crucible_gate.perfboard`, beside `gateHelper:
{apiVersion, version}`. They are the envelope's alone: the board is sent no tool versions.

**Tiers, `regression` and the gate.** `module` and `--entry module/layout/<stem>` run a board as its own run, beside
the `eda-pytest` and `eda-gate` entries. `regression` files one run per board under `regression`, keyed by its entry
in `entries[]`, beside the pytest union run (only when an `eda-pytest` entry exists) and the `eda-gate` runs, and sums
their counts. `pre-merge-gate` runs each board as its own suite under `module`, with a row of its own
(`client: eda-crucible.py`); `--suites` selects one by key. A stale result fails that board's row only. A project of
only boards needs no pytest.

### SKiDL ERC — `netlist = "skidl"` and `check`

**The declaration.** A project maps `netlist = "skidl"` in `[eda.traits]` and lists its SKiDL scripts in
`[eda.skidl] scripts`: a non-empty list of `.py` paths, relative to the project dir or absolute, each of which must
exist. A missing path, a path that is not `.py`, an empty list or a value that is not a list is refused, naming
`[eda.skidl] scripts` and the file. `[eda.skidl]` is closed: any key beside `scripts`, `env` and `netlists` is
refused. `env` is the scripts' declared environment ("A tool's environment" above). `netlists` (optional) lists the
`.net` files the scripts write, each an existing `.net` file relative to the project dir or absolute ("The netlist
freshness" below). A tier verb never runs the scripts.

```toml
[eda.traits]
netlist = "skidl"

[eda.skidl]
scripts = ["controller-board/board.py"]
netlists = ["controller-board/board.net"]
```

**How it runs.** `check` runs each script as `<interpreter> <script>`, with the interpreter resolved as above but
never probed for pytest:

- **in the script's own directory**, so the netlist and the `.erc` log it writes land beside it;
- **headless** (`QT_QPA_PLATFORM=offscreen`, `DISPLAY` and `WAYLAND_DISPLAY` unset), in the client's child
  environment with `[eda.skidl] env` set over it: the client injects nothing from `.env`. The project declares
  `KICAD8_SYMBOL_DIR` in `[eda.skidl] env`, or the script sets it itself before it imports `skidl`; under
  `--hermetic` the declared value is set before the wrap, which keeps it;
- **every script**, even after an earlier one fails.

**The verdict.** SKiDL's `ERC()` exits 0 even when it finds errors, so `check` reads the ERC summary line each
script prints on stderr. A script fails when it exits non-zero, when its `ERC INFO: <N> errors found while running
ERC.` line states N > 0, or when it prints neither that line nor `ERC INFO: No errors or warnings found while
running ERC.` (ERC did not run). The `No errors or warnings found` line reads as 0 errors and 0 warnings; warnings
never fail a script. The envelope carries `erc: [{script, exit, errors, warnings}]`, `null` where no summary line
was found, and is `ok: false`, exit 1, when any script failed.

**Filing.** `--agent` is optional. With it, each failing script is filed as one compile run in the `skidl` format,
carrying its stderr; the board never stores a `skidl` report as clean. A clean check files nothing.

**The canonical netlist.** A KiCad netlist (the s-expression `export`) is compared by its canonical form, never as
bytes: its components (`ref`, `value`, `footprint`, and `libsource` lib and part) and its nets (name → set of
`REF.PIN`). Everything else is ignored: `date`, `source`, `tool`, the fields (SKiDL's `SKiDL Line` among them),
`tstamps` and `sheet`. SKiDL's netlist is not stable byte for byte (its `date` has minute resolution, and an
unrelated edit moves a `SKiDL Line`), so two runs a minute apart, or a run after a comment-only edit, have one
canonical form. The digest is the sha256 of the canonical form serialised in a fixed order (sorted keys, sorted
pins), 64 lowercase hex characters. The client and `crucible_gate.perfboard` each carry the reader, standard library
only, and agree on the form and the digest. A text that is not a KiCad netlist (empty, prose, unbalanced, an
unterminated string, a top-level form other than `export`, bytes that are not UTF-8) is reported,
`<file> is not a KiCad netlist: …`.

**The netlist freshness.** `check` reads each `[eda.skidl] netlists` netlist (its bytes, modification time, inode
and canonical form) before any script runs, runs every script in place as above, then judges each netlist:

- **an unchanged circuit** passes, and the bytes read before are written back, so a `check` leaves no date-only
  change in the working tree;
- **a changed circuit** fails, and the regenerated file is left in place: `<netlist>: the script now produces a
  different circuit than the one committed; the regenerated file stays, as the change to commit`;
- **a netlist no script rewrote** (its modification time and inode unchanged) fails: `<netlist> was not rewritten
  by any script in [eda.skidl] scripts: name the script that writes it there, or drop it from [eda.skidl]
  netlists`;
- a netlist gone or unreadable before or after the scripts ran, or one that is not a KiCad netlist, fails naming
  it.

The envelope is `ok: false`, exit 1, and its `error` counts the failing netlists beside any failing script. With
`--agent` each failing netlist is filed as one `skidl` compile run carrying that message; no new format. The same
holds in the gate's check stage, `--hermetic` too: a stale netlist stops the gate at `stage: check`. A netlist a
board declares need not be listed here; the board's own check is in "A board's netlist" above.

**Without `netlist`.** A project that maps no `netlist = "skidl"` has no check: an explicit `check` is refused,
`ok: false`, naming `[eda.traits] netlist` and `[eda.skidl] scripts`, before anything is posted.

**The gate.** When `netlist = "skidl"` is mapped, `pre-merge-gate` runs `check` first, on every gate, scoped by
`--suites` or not. A failing ERC stops it at `stage: check` with the shared step-abort help and a `gate-step-abort`
warning: no suite runs. `--skip-check` skips the stage. Without `netlist = "skidl"` the gate has no check stage and
gives no warning for it. A project that maps `netlist = "skidl"` and declares no eda entry gates on its stages alone
(`--skip-check` then leaves nothing to gate when it maps no `drc`, and is refused); a project left with no stage and
no eda entry is refused, naming the eda entries, `[eda.traits]`, `--skip-check` and `--skip-drc`.

### KiCad DRC and ERC — `drc = "kicad"` and `drc`

**The declaration.** A project maps `drc = "kicad"` in `[eda.traits]` and names its KiCad files in `[eda.kicad]`:
`pcb`, a list of `.kicad_pcb` files, and `sch`, a list of `.kicad_sch` files, each relative to the project dir or
absolute. At least one of the two is a non-empty list. A missing file, a wrong suffix or a value that is not a list is
refused, naming the field; `[eda.kicad]` is closed, and any key beside `pcb`, `sch` and `env` is refused naming them.
`env` is kicad-cli's declared environment ("A tool's environment" above), set over the child environment of every
kicad-cli run; it names no file, so a table holding only `env` is refused naming `pcb` and `sch`. A tier verb never
runs kicad-cli.

```toml
[eda.traits]
drc = "kicad"

[eda.kicad]
pcb = ["pcb/controller.kicad_pcb"]
sch = ["pcb/controller.kicad_sch"]
```

- **Declare root sheets only.** `kicad-cli sch erc` on a root sheet checks its sub-sheets too, so a sub-sheet listed
  beside its root is checked twice.
- **Keep a `.kicad_pro` beside each file.** kicad-cli reads its rules, severities and ignore list from the sibling
  `.kicad_pro`; a file with no sibling `.kicad_pro` is checked with KiCad's defaults.

**How it runs.** `drc` runs `kicad-cli pcb drc` on each `pcb` file, then `kicad-cli sch erc` on each `sch` file, each
with `--format json --severity-error --exit-code-violations -o <report>`:

- **in the project dir, headless**, with no interpreter: `drc` needs none and spawns none;
- **kicad-cli is found on the PATH every eda child gets**, so one in the declared interpreter's venv `bin/` comes
  first ("The venv's tools come first" above). With none there, `drc` is refused naming `kicad-cli` and that PATH,
  before anything is posted;
- **every file**, even after an earlier one fails;
- **each report is numbered**: `<reports>/<i>-<stem>.drc.json` for a pcb and `<reports>/<i>-<stem>.erc.json` for a
  sch, `<i>` the file's 1-based place in its list, so two files of the same stem each keep their own report.
  `<reports>` is `test-reports/<agent>` under the project dir with `--agent`, else `test-reports`.

**The verdict.** Exit 0 passes a file; anything else fails it. kicad-cli exits 5 when the check found errors
(`--exit-code-violations`). The envelope carries `drc: [{file, command, exit}]` and is `ok: false`, exit 1, when any
file failed.

**The policy is the project's.** `--severity-error` reports only what the project's own `.kicad_pro` rates an
error. A violation the `.kicad_pro` ignores, or rates a warning, never fails `drc`.

**Filing.** `--agent` is optional. With it, each failing file is filed as one compile run in the `kicad` format, the
post's `source` the file's declared path, under which the board files each diagnostic. An exit 5 is filed with its
report as kicad-cli wrote it; any other failure (or an exit 5 that left no report) is filed as the line
`kicad-cli <command> exited <n> on <path> (error)`, followed by kicad-cli's output without its wx `Debug:` lines. The
board never stores a `kicad` report as clean. A clean `drc` files nothing.

**Without `drc`.** A project that maps no `drc = "kicad"` has no drc: an explicit `drc` is refused, `ok: false`,
naming `[eda.traits] drc` and `[eda.kicad]` `pcb` and `sch`, before anything is posted.

**Under `--hermetic`.** kicad-cli runs inside the hermetic wrap, with the wrap's own `HOME`, so the user's global
KiCad library tables are absent. Keep the library tables a board needs project-local, beside its `.kicad_pro`.

**The gate.** When `drc = "kicad"` is mapped, `pre-merge-gate` runs its drc stage after its check stage and before
any suite, on every gate, scoped by `--suites` or not. A failing file, or no kicad-cli, stops it at `stage: drc`
with the shared step-abort help (its remedy naming `--skip-drc`) and a `gate-step-abort` warning: no suite runs. With
`--agent` the failing files are filed as `drc` files them. `--skip-drc` skips the stage. Without `drc = "kicad"` the
gate has no drc stage and gives no warning for it. A project that declares no eda entry gates on its stages alone,
and its passing envelope names its last stage (`stage: drc`); a drc-only gate needs no interpreter. A gate left
with no stage and no eda entry (a drc-only project with `--skip-drc`, or both stages skipped) is refused, naming the
eda entries, `[eda.traits]`, `--skip-check` and `--skip-drc`.

### ngspice decks — `sim = "ngspice"`

**The declaration.** A project maps `sim = "ngspice"` in `[eda.traits]` and lists its decks in
`[[eda.ngspice.decks]]`, with an optional `env` ("A tool's environment" above):

```toml
[eda.traits]
sim = "ngspice"

[eda.ngspice]
env = { SPICE_LIB_DIR = "lib" }        # optional

[[eda.ngspice.decks]]
deck = "sim/rc.cir"                    # required
[eda.ngspice.decks.meas]               # optional; it belongs to the deck above
vmax  = { min = 3.5, max = 3.8 }
trise = { max = 2.5e-3 }               # one side may be open
```

- **`deck`** is an existing `.cir` file, relative to the project dir or absolute; a missing file, a directory or
  another suffix is refused naming `[[eda.ngspice.decks]] deck`.
- **The key.** Each deck is the `integration` entry `integration/sim/<stem>`, framework `eda-ngspice`. Two decks whose
  files share a stem, and a deck key equal to a `[targets]` key, are refused naming both.
- **The bounds rule.** `meas` is optional: each key is a measurement name and each value a bound holding `min`, `max`
  or both, each a finite number of any sign (not a boolean, `nan` or `inf`), with `min` ≤ `max`. A bound is
  inclusive. Values are compared as ngspice prints them, to 6 significant digits, so a bound with `min` = `max`
  passes only at the printed value. A name is refused if it is `runs` in any case, holds whitespace or `=`, or equals
  another name of the same deck once both are lowercased. A deck with no `meas` is checked only for running.

**Where it runs.** There is no `sim` verb: a deck runs wherever entries run. `integration` runs it beside the tier's
other entries, each its own run; `integration --entry integration/sim/<stem>` runs it alone; `regression` files its
own run beside the pytest run; the gate runs it as a suite of its own under `integration`, which `--suites` can name.
A deck never joins the pytest selection and never probes `crucible_gate`.

**How it runs.** The client opens a run (framework `eda-ngspice`) and writes its `run-start` total, 1 + the declared
measurements. It runs `ngspice -b <deck file name>` in the deck's directory, headless, with `[eda.ngspice] env` set
over its environment and no other child's. ngspice's stdout goes to a file in the run's reports dir; its stderr is
echoed. After ngspice exits the client writes one case per name, every case's suite the declared `deck` path:

- **`runs`** passes when ngspice exits 0, even when a measurement failed. On any other exit it fails with ngspice's
  stderr, stripped and capped at 20 lines, and every declared measurement fails as not measured.
- **Each measurement** passes inside its bounds; outside them it fails with `<name> = <value> outside [<min>, <max>]`,
  an open side written `-inf` or `inf`.

**The reading rule.** A measurement is read from the first stdout line, anywhere in the output (not confined to a
`Measurements for` block; a `.control` block prints none), matching `<name> = <value>` with the value in exponent
form (`4.96629e+00`). Names are compared lowercased, since ngspice prints them lowercased. Anything after the value
(`at=`, `targ=`/`trig=`, `from=`/`to=`) is ignored. A value not in exponent form, such as `Stack = 0 bytes.` in the
memory statistics, is not a measurement. With no matching line the case fails `<name> was not measured`; when
ngspice's stderr says that measurement `failed!`, its `Error: measure  <name> …` line is appended. A name the deck
never measures (a typo) reads the same way.

**What reaches the board.** No passing value reaches the board: a passing case carries none. The run's `raw` is
ngspice's stderr, empty for a quiet passing deck. A SIGTERM while ngspice runs takes its process group down and
aborts the run, which holds its `run-start` total and no case.

**No interpreter for decks.** A deck spawns ngspice, never the project's interpreter, so a project whose only
entries are decks needs no `[eda] python`, and its envelope carries no `gateHelper`. A deck run still reads the
board's health once and is refused, posting nothing, when the board decodes no `crucible-events` stream; its relay
batches within the board's body limit.

**`ngspice` on the PATH.** ngspice is found on the PATH every eda child gets, the declared interpreter's venv `bin/`
first ("The venv's tools come first" above), and that binary is the one run. It is looked for once per invocation,
only when a deck is among the entries, before any run opens: with none there, every verb that would run a deck is
refused naming `ngspice`, with the hint to install it or put it in the venv's `bin/`, and posts nothing. In the gate
that refusal comes after the check and drc stages, where the interpreter refusals come. A project with no deck never
looks for ngspice.

**Under `--hermetic`.** ngspice runs inside the hermetic wrap with the wrap's scratch `HOME` and the declared `env`
kept, so a user `~/.spiceinit` is not read under it. Keep what a deck needs in the deck or beside it.

## Schema versions and migration

The store carries its schema version in `PRAGMA user_version`, and the server
reports it as `store.schemaVersion` on both health routes and at startup:

```text
[crucible] store /path/to/crucible.db (rule: cwd-data, schema v38)
[crucible] migrated store schema v0 -> v38 (pre-upgrade backup: /path/to/crucible.db.pre-upgrade-1787213052079)
```

- **Migration is automatic and transactional.** Each step's schema change and
  its version stamp share one transaction, so a store is never left at a version
  whose structure is absent. A store already at the current version migrates
  nothing and reports `migration: null`.
- **A backup is written before the first mutating write**, WAL-safely, as
  `<path>.pre-upgrade-<epoch>` — the same sibling convention as
  `<path>.corrupt-<epoch>`. It holds the pre-migration state; keep it until the
  upgrade looks right, then delete it. `:memory:` stores are exempt.
- **A store from a NEWER Crucible is refused, not quarantined.** The server exits
  non-zero naming both versions and the remedy, and touches nothing — no rename,
  no fresh db, no writes. This is the one deliberate exception to the boot-safety
  rule below: quarantining a readable, newer database would rename your live data
  aside and start empty. Fix it by upgrading Crucible, or by restoring a backup.
- **An UNREADABLE store still quarantines and boots** exactly as before (see
  Corrupt database recovery) — that path is unchanged.
- **A failed migration fails loudly**: the step's transaction rolls back, the
  version stays where it was, the error names the backup, and the server does not
  begin serving on a half-migrated store.
- **An upgrade restarts the service.** When `crucible-axi install` re-provisions
  the server to a new version and a systemd `--user` unit is active, the unit is
  restarted so the running daemon is the new code — never a new binary behind an
  old process. A re-run at the same version restarts nothing, so live SSE
  subscribers are only dropped by a real version change.

## Upgrading

The upgrade commands are in the README's [Upgrade](../README.md#upgrade)
section, the install guide; this section does not repeat them. The install
one-liner is also the upgrade path (CR-CRU-072). It advances an existing install
and then re-runs the staged install, so the CLI and the provisioned server move
in lockstep; on an already-current machine it reports `already current` and does
no work.

- **`uv tool upgrade crucible-axi` alone is not enough by hand.** It resolves
  within the constraint the tool was installed under, so a tool installed as
  `crucible-axi==X` reports nothing-to-upgrade forever. The installer uses
  `uv tool install --upgrade`, which ignores that pin. Measured against uv
  0.11.8. Upgrading by hand also names the python; the README's
  [Upgrade](../README.md#upgrade) section shows how and why.
- The server half follows because the `server` stage counts as converged only
  when the installed server is exactly the new release's pinned version.
- A systemd `--user` unit is refreshed by the same run, so the daemon is the new
  version rather than a new binary behind an old process.
- A re-install fills a missing `[client] url` into the install's `crucible.toml`
  and a missing `[server] port` into the server's, never overwrites one that is
  set, and names what it filled: the `[manifest]` stage lists each filled file
  with its key and value under `filled`, and each file it left alone with the
  reason under `notFilled`. The port filled is the one the server boots on
  today, never a probed one. An install that leaves that file with no
  `[client] url` (no server on this machine, or a fill it could not make)
  names the file and the key under `boardUndeclared`, and its `help` says to
  declare `[client] url = "http://<host>:<port>"` there, because a client with
  no board declared refuses.
- The `[fleet]` stage overwrites the stack-declaration schema at
  `<target-dir>/clients/crucible-declaration.schema.json`, and the `[manifest]`
  stage lists it in `crucible-clients.json` under the `declaration_schema` key
  as `{path, version}`, the version read from the packaged copy. A declaration
  writer finds the schema through that key.
- The `[fleet]` stage lays down all seven clients (bun, python, rust, mvn,
  arduino, go and eda), and the manifest lists each under `clients`. The Go
  client's `test`,
  `regression` and `pre-merge-gate` need go 1.24 or later on `PATH`; an older
  go, or none, is refused before anything runs.
- The Go client's `check` compiles the module (`go build ./...`), and
  `check --tests` compiles every package and test file without running a test
  or a vet check; a failing compile filed under an agent id is one compile run
  of format `go`. `--coverage` on `test` and `regression` sends each module's
  coverprofile as `go-coverprofile`: statement coverage on the run's `lines`
  axis. A board whose health does not list `go-coverprofile` refuses the run
  before it opens. The client adds no `-coverpkg`; set
  `GOFLAGS=-coverpkg=./...` to measure across packages.
- The Go client's tiers are declared by build tag: `//go:build <tier>` in a
  `_test.go` file that declares a test. The tier verbs `unit`, `module`,
  `integration`, `e2e` and `bdd` run only the tests the tier's tag adds, never
  an untagged test, into one run filed under its tier. A tier no module
  declares is refused, and so is a tier test whose name is also declared in a
  test file the untagged build compiles. `regression` runs the untagged tests
  and then every declared tier's tests. The `pre-merge-gate` runs each
  declared tier as a suite with its own row, filed under that tier, beside the
  `untagged` row (the whole run), filed under `regression`; `e2e` is listed
  and excluded. `check --tests` also compiles each declared tier's test
  files under its tag. A module whose `go.mod` `go list` rejects has
  `regression` and the gate refused (`declaration-refused`), not run red, even
  in a project that declares no tier.

### Upgrading TO 0.5.0

- **Re-run the install after upgrading the package**, as the README's
  [Upgrade](../README.md#upgrade) section shows. Only the install's `fleet`
  stage lays down what 0.5.0 adds: the eda client (`eda-crucible.py`), the shared
  modules `_crucible_scope.py`, `_crucible_hermetic.py` and
  `_crucible_tripwire.py`, the shipped `crucible.toml` with its new `[hermetic]`
  table, the declaration schema at version 13, and the `crucible-gate` wheel in
  `<target-dir>/wheels/`. Upgrading the package alone leaves the old fleet.
- **The store moves from schema version 25 to 26 on its first start, by
  itself.** The server first writes its recovery point,
  `<store>.pre-upgrade-<epoch>` (see [Schema versions and
  migration](#schema-versions-and-migration)). A 0.4.0 server refuses a
  version-26 store, so going back to 0.4.0 means restoring that file.
- **Check stack files that call these tier verbs.** Each now needs the tier
  declared, and answers `tier-run-undeclared` without it:
  - rust `e2e` needs `[profile.e2e]` in `.config/nextest.toml`, and
    `e2e --profile` is now a usage error (exit 2) — see [Rust tier
    verbs](#rust-tier-verbs);
  - Maven `e2e` needs a `pom.xml` profile with the id `e2e`, and `module` needs
    `--module` or a `module` profile — see [Maven tier
    verbs](#maven-tier-verbs).

  A rust or Maven tier run that selects no test, and an arduino `unit`,
  `integration` or `e2e` run whose reports hold no case, or only skipped ones,
  is now refused with `tier-selection-empty` (see each stack's section, and
  [Arduino tier verbs](#arduino-tier-verbs)).

### Upgrading TO 0.2.1 — re-run the install, do not stop at the package

0.2.1 fixes an install that resolved no operator configuration at all, and part
of that fix is a file the **install** lays down: the distribution's own
declarations at `<install dir>/clients/crucible.toml`, plus the server's
operator-editable file beside its database. Upgrading only the package —
`uv tool upgrade` or `pip install -U crucible-axi` — moves the code and lays
down **neither**, because the `[fleet]` and `[manifest]` stages are what write
them.

So on a machine carrying a 0.2.0 install, re-run the install after upgrading, as
the README's [Upgrade](../README.md#upgrade) section shows. Until you do:

- a client still resolves configuration from the operator file at
  `<install dir>/crucible.toml` rather than from the shipped declarations, which
  is the aliasing 0.2.1 removes; and
- if that operator file was ever purged, every client verb fails with
  `RuntimeError: no shipped limit defaults found at …` rather than degrading to
  the recommended values. Re-running the install repairs it.

Nothing is lost by re-running: an operator-EDITED `crucible.toml` survives, and
the stages report `converged` when there is nothing to do.

## Run as a service (systemd `--user`)

`crucible-axi install` provisions `~/.config/systemd/user/crucible-server.service`
on any machine with systemd and a user D-Bus session, then `enable --now`s it.

```sh
systemctl --user status crucible-server
systemctl --user restart crucible-server
systemctl --user stop crucible-server      # clean: Result=success, never failed
journalctl --user -u crucible-server -f
```

Facts worth knowing when it misbehaves:

- **`--user` only.** No root, no `sudo`, nothing under `/etc/systemd/system` —
  the same user scope as `bun add -g`.
- **`ExecStart` is absolute** (the argv `serve` uses), and the unit sets
  `PATH=<resolved bun dir>:/usr/local/bin:/usr/bin:/bin`. That PATH is load
  bearing: the published `crucible-server` bin is a shim that spawns `bun`
  itself, and a unit inherits no shell PATH. Without it the service dies
  `status=127` (`spawn bun ENOENT`) in a `Restart=on-failure` loop.
- **Only `CRUCIBLE_DB`, when it was set at install time, is forwarded.** Change
  the store by re-running `crucible-axi install` with the new value (it
  rewrites the unit only when the text actually changes). Change the port in
  the `[server]` table of the server's own `crucible.toml` (see "The listener"
  below), then `systemctl --user restart crucible-server`.
- **`systemctl --user stop` is a clean stop**, not a failure: the server
  checkpoints active cycles on SIGTERM and exits, and the unit reports
  `Result=success`.
- **Opt out** with `crucible-axi install --no-service` or
  `CRUCIBLE_NO_SERVICE=1`. With no systemd or no user bus the stage reports
  skipped-with-reason and the install still exits 0.
- `crucible-axi uninstall` removes the unit **first**, before de-provisioning the
  server — otherwise systemd would be left restarting a deleted binary.

## Teardown (uninstall)

```sh
crucible-axi uninstall          # program only — store and config survive
uv tool uninstall crucible-axi  # LAST: a running tool cannot remove itself
# or both in one step:
curl -fsSL https://raw.githubusercontent.com/anthill-tec/crucible/master/install.sh | sh -s -- --uninstall
```

A plain uninstall reverses **program artifacts only** — the user-scoped server
package and its `crucible-server` symlink (`bun remove -g`, using the same
absolute Bun the install resolved). Stage order is `unit`, `server`, `config`,
`store`: the service first, destructive last, so a failing step can never leave
data gone and the program installed.

Kept by default, and named with their paths in the envelope:

- the **store** — `$XDG_DATA_HOME/crucible`, else `~/.local/share/crucible`
- the **config** — `<target-dir>/crucible-clients.json` (default `~/.crucible`)
- **Bun** — the install only guarantees it, it does not own it, so it is never
  removed

Add `--purge` to destroy the store and config. Nothing else does: a
non-interactive run always retains (automation cannot silently lose a
database), and an interactive one asks once — naming both paths and the store's
size — and keeps them on empty input, EOF, or Ctrl-C. Absent artifacts converge
with no subprocess, so re-running is indistinguishable from running once.

## Running the install suites without touching this machine

The python suites under `tests/client/` drive the **real** installer: it writes
files, and two of its stages would otherwise run `bun add -g` and
`systemctl --user enable --now`. The suite that exercises the whole install-then-
resolve path is
`tests/client/fleet/integration/test_an_installed_deployment_resolves_its_configuration.py`.

They are safe to run directly, and safer still under `bwrap` — the script below
passes `--dev-bind / /`, `--tmpfs "$HOME"`, a read-only re-exposure of bun,
`--tmpfs /run/user/<uid>`, `--unshare-user`, `--unshare-pid` and
`--unshare-net`, so an escaped write lands on memory and nothing reaches a
board, PyPI or npm:

```sh
scripts/sandboxed-install-tests.sh              # the install-touching suites
```

Run directly, each suite pins `$HOME`, `$XDG_DATA_HOME`, `$XDG_CONFIG_HOME` and
`$BUN_INSTALL` into a temporary root, stubs those two stages, and asserts
afterwards that this machine's real `~/.crucible`, `~/.local/share/crucible` and
`~/.config/systemd/user` did not move. This command runs both tiers:

```sh
python3 -m unittest discover -s tests/client -t .
```

CI runs the same two tiers as separate steps, `tests/client/unit` then each
area's `tests/client/<area>/integration`, each with the repo's `.venv/bin/python` inside the
hermetic wrapper, `clients/_crucible_hermetic.py` (`scripts/hermetic/README.md`).

Those two layers protect you from code that plays by the rules. A hardcoded
path, an `expanduser` evaluated before the environment is patched, or a
subprocess handed a stale environment would escape them — which is what the
kernel-level sandbox above is for. Its other invocations:

```sh
scripts/sandboxed-install-tests.sh              # the install-touching suites
scripts/sandboxed-install-tests.sh -k pattern   # your own narrowing
scripts/sandboxed-install-tests.sh -k ''        # the whole directory
```

**The bare command is narrow on purpose.** `--unshare-net` is part of the
isolation, but once `scripts/provision-test-caches.sh` has run, no suite needs
the network: the suite's caches live under `.cache/test-suite/`, inside the
checkout the sandbox keeps bound. What the sandbox takes away is your home:
`--tmpfs "$HOME"` hides everything under it except bun's prefix, which is
re-exposed read-only, and the script sets `PATH` to that bun and the system
directories only. A toolchain kept under your home (rustup and cargo,
arduino-cli's data, Playwright's browsers) is out of reach inside the sandbox,
so with no arguments the script targets the install-touching suites — which is
what the sandbox exists for. `-k ''` widens to everything, and the suites that
drive a toolchain kept under your home can fail when you do.

The script is the documented command; read it for the exact invocation. Each
part of its isolation carries its own guarantee:

- `--dev-bind / /` keeps the toolchain (`python3`, `uv`) reachable.
- `--tmpfs "$HOME"` shadows your real home, so a write that ignored every
  environment variable lands on memory and evaporates.
- bun lives under `$HOME/.bun`, which that tmpfs hides, so it is re-exposed
  OUTSIDE `$HOME` with `--ro-bind` and `--setenv BUN_INSTALL`: suites resolve
  the binary, and no run can write into your real bun prefix.
- `--bind` on the checkout keeps it writable, because the suites read the repo's
  own files and the runner writes caches.
- `--tmpfs /run/user/<uid>` removes the session bus, so a stray
  `systemctl --user` fails loudly instead of touching your real session.
- `--unshare-user` and `--unshare-pid` drop privileges and stray processes;
  `--unshare-net` means nothing can reach a board, PyPI or npm.
- It sets **no** `CRUCIBLE_*` variables: the suites own their own stubbing, and
  a sandbox that overrode them would make a suite fail for a reason unrelated to
  the code.

It needs `bubblewrap` (`bwrap`) and refuses to run unsandboxed if it is absent,
rather than handing you a false assurance. It is deliberately **not** part of
CI: `bwrap` is not guaranteed on a runner, and a runner's `$HOME` dies with the
container anyway — the value of this script is protecting a real workstation.

## Environment variables, and the connection that is no longer one

The server is **loopback-only by default** — the API is unauthenticated and
`dataPath` ingest reads server-side files, so it binds to `127.0.0.1` unless you
deliberately widen it.

Two environment variables remain, and neither of them configures the
connection. They are the two questions that have to be answered *before* a
configuration file can be found at all, which is exactly why they could not
become lines in one:

| Env var | Default | Meaning |
|---------|---------|---------|
| `CRUCIBLE_DB` | *(see "Database path")* | SQLite database the server opens; overrides both the adopt-an-existing-`./data/crucible.db` rule and the `$XDG_DATA_HOME` / `~/.local/share` default. It is also how the server locates its own `crucible.toml`, which sits beside that database |
| `CRUCIBLE_PROJECT_KEY` | *(the project's `.env`)* | The project a client reports its runs under — identity, read from the same project `.env` the clients already read, before any project directory's file is consulted |

### The listener — `[server]`, in the server's own file

The listener is declared in the `crucible.toml` beside the server's database —
the same file its limits live in, found by the same rule that finds the
database. Copy this table into it:

```toml
[server]
host = "127.0.0.1"
port = 3849
```

Those are the shipped defaults, so a server with no file of its own binds
exactly where it always did. Keep `host` at `127.0.0.1` unless you have a
specific, secured reason to widen it: `0.0.0.0` hands an unauthenticated
file-reading API to the network.

`crucible-axi serve --host <addr> --port <n>` **writes** `host` and `port`
into that `[server]` table and then boots the server, printing the file it
wrote and each value it put there — the setting is typed on the command line
rather than exported, and it is not a per-run twin of anything. The choice
therefore survives the shell, and the next plain `crucible-axi serve` honours
it. An explicit `startServer({ port, hostname })` argument — the in-process
test seam — is the only thing that outranks the file.

```sh
# move the listener: writes host + port into the server's crucible.toml,
# names the file and the values on stdout, then boots
crucible-axi serve --host 127.0.0.1 --port 3850

# and afterwards the declaration is the setting — nothing to re-type
crucible-axi serve
```

### The board — `[client]`, in the project's own file

Where the clients post is `[client] url`, read from a chain of two steps: the
`crucible.toml` of the project directory they run in (beside the `.env` they
already read), then the install's `crucible.toml`. The first file that declares
a non-empty `url` wins. A file with no `url` — no `[client]` table, a missing,
empty or non-string `url`, or a file that does not parse — is passed over for
the next, so a project file that declares only `[gate] skip` reaches the board
its install names. The installer writes the install's, naming the board it set
up, for example:

```toml
[client]
url = "http://127.0.0.1:3850"
```

When neither file declares one, a client refuses every verb that must reach
the board: one `ok: false` envelope naming each file and why it was passed
over, and nothing sent. A verb that sends nothing (`--help`, or a run that files
nothing on the board) still runs. To fix it, re-run the
installer, or declare `[client] url` in the project's own `crucible.toml`. An
install with no local server must declare it. An upgraded install whose file
never named a board has none until `crucible-axi install` is re-run: the re-run
fills it from the local server's port, and the install output names the file
under `boardUndeclared` whenever it leaves the file without one.

The value is re-read at the point of use, so an edit takes effect on the next
verb with nothing restarted and nothing exported — and a verb that resolves a
board other than the machine's own names it as `context.board` in its own
envelope: the board is named when it differs from the install's declared
`url`, and always when the install declares none. A run that landed somewhere
unexpected is legible in the output of the command that sent it.

### A development board beside a production one

This is the case the two declarations exist for, and it is a pair of file
edits. In the development server's own `crucible.toml`, beside its own
database:

```toml
[server]
host = "127.0.0.1"
port = 3850
```

…and in the `crucible.toml` of every project whose runs belong on that board:

```toml
[client]
url = "http://127.0.0.1:3850"
```

Nothing else changes: the production install keeps its own file, its own
database and its own port, and no shell has to remember anything. Pick the
second port from the range `[server] port_range_min` / `port_range_max`
declare — the installer probes that same range by binding each candidate, so a
port outside it is one no install would ever have chosen.
