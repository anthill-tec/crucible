# DN — chores: maintenance work recorded on the board

**Status:** APPROVED 2026-12-20 by the user; amended the same day in the storyboard review (ruling 8) and for
Model B #1913 (ruling 14). Rulings 1–15 below were made by the user on 2026-12-20, and §13 holds the review's rulings.
Model B accepted owning the chore lifecycle (#1908, answered as #1909; R3 settled as #1910).
**Origin:** the user, 2026-12-20: "we need a way to add a Chore just like we add CRs today".
**Amends:**

- PRD §1: the board also records maintenance work, which is never scored;
- DN-crucible-agent-activity §3: a session's attribution may be a chore's task;
- DN-crucible-wave-track-release and DN-model-b-language: a lane holds one open item, a CR or a chore.

**Storyboard:** `.lavish/crucible-v2-design.html` §chores, frames F36–F39, APPROVED 2026-12-20.
**Release:** 1.2.0.

## 1 Why

A chore is work that changes no behaviour of what ships: configuration, docs, CI settings, release housekeeping,
removing unwanted tests. It has no spec and no tests of its own, and today it leaves no trace on the board except
loose commits.

- During a chore, Now reads "Nothing running".
- The roadmap, `next` and History see only CRs.
- Chore work is never seen. The strip and restore of the 1.1.0 docs during the 1.0.1 release is an example.

## 2 Principles (binding)

1. **Crucible records and shows. It never acts** (PRD §1). It runs no chore, and where a chore crosses its
   boundary the board flags and never refuses (ruling 3).
2. **Model B owns the chore lifecycle** (#1909). Crucible records the states and verbs Model B accepted. It invents
   no workflow rule of its own.
3. **Only delivered value is scored** (ruling 5). A chore has no points. It counts in no velocity, burndown or
   forecast.
4. **A chore is a plan without a CR** (ruling 1). It reuses the queue, the plan and its cycles, `next`, the waves and
   History. It never becomes a parallel kind of entity with copies of each of them.

## 3 Rulings (the user, 2026-12-20)

1. **Shape.** A chore is one or more ordered **tasks**, followed the way a CR's plan follows its cycles. A one-task
   chore is legal. Tasks run in order, one active at a time. A task found along the way is appended, and a task can
   be skipped with a reason.
2. **Testing.** No testing is mandatory. When a chore needs a test run, the orchestrator adds it as a task, and the
   run is filed against that task as a run is filed against a cycle.
3. **Boundary** (one definition with Model B, #1909/#1910). A chore never changes **how what ships behaves**. A
   prose-only edit to a shipped file is a chore: a help line, a code comment, a skill's wording. The orchestrator may
   ask the user before planning one.
4. **The flag.** A project declares its **deliverable paths** in `crucible.toml`. At close, a chore whose commits
   touch one is flagged "touched a deliverable — check it is prose only". It is never refused.
5. **No points.** Progress is tasks done out of tasks listed.
6. **The board is the record.** No spec file. A note in the repository is optional and generated (§9).
7. **Branches.** A chore runs on **develop**, a **release branch** or a **hotfix branch**, planned or unplanned,
   never on a feature branch. Feature branches are for CRs.
8. **One open item per lane** (the user, review of F37, reversing "beside a CR"). A lane holds one open CR **or**
   one open chore, never both. A chore is a sequence of its own, which is why it never runs on a feature branch.
   The one-open guard counts chores.
9. **Waves.** A planned chore sits in a release's wave with the CRs, in seq order, and `next` can return it. The wave
   is not finished until its chores close. An open chore holds the next CR, as an open CR does.
10. **Unplanned chores**, found during other work, are filed and run at once. They sit in an **Unplanned** row under
    their release, outside the waves, and `next` never returns them.
11. **Who files.** Only Mainline, or a Solo orchestrator, files a chore. A Track raises one to Mainline, as it does a
    CR.
12. **Ids** are `CHORE-<PRJ>-NNN`, numbered per project.
13. **On a release branch,** a defect found during the release is a FIX. Release housekeeping (the version, the
    CHANGELOG, a docs strip) is a chore. The orchestrator files it at release start; release start never files it.
14. **History and release notes.** A release's chores all show in their own **Maintenance** group in History. The
    drafted release notes' `### Maintenance` section lists only the chores a user of the release would notice: those
    whose named commits touched a declared **notes path** (§10; Model B #1913). Neither counts toward the release's
    CRs.
15. **Agent activity.** A chore's task is a valid work item for a session (#1909 e).

### Rulings on SCRUM (the user, 2026-12-28; F45 *SCRUM, a swim lane for design and control*)

16. **SCRUM work is a chore.** Review, gap analysis, design, storyboards, specs and planning use tokens and are accounted for. Each wave has one SCRUM chore, whose tasks they are.
17. **It is counted once.** Design is SCRUM's cost and no CR's. A gap analysis names its CR, which can then show that cost beside its own. Running a CR's cycles is control, and is that CR's.
18. **It costs, and has no velocity.** The release's cost takes it in; points and burndown don't.
19. **It runs beside the CRs,** on Mainline's own lane, so ruling 8 stands. **A SCRUM task may be taken up again,** which ruling 1 doesn't allow other chores.
20. **On the Timeline SCRUM is a swim lane,** not a view: it holds the orchestrators, in design and in control, with the person they answer to and the other projects they write to, above the tracks.
21. **The orchestrators are the gate to the person.** An agent's question goes to its orchestrator, so every question to a person starts from one.
22. **A chore, SCRUM included, works with every part of the Timeline** just as a CR does.
23. **A chore names no goal.** Its reason says why. Documents are among its work.

## 4 The model

| CR today | Chore |
|---|---|
| queue entry, kind `cr` | queue entry, kind `chore`, with its **reason** and **branch** |
| `cr-plan`, then `plan-file` with cycles | `chore-plan` with the tasks, in one step |
| cycle, kind `red-green`, `verify` or `fix` | cycle, kind **`task`** |
| `cycle-activate`, `cycle-done`, `cycle-skip` | `task-activate`, `task-done`, `task-skip` |
| `cr-close`: the gate checked, `cr-merged` filed | `chore-close`: no gate, the flag, `chore-closed` filed |
| `cr-void` | `chore-void` |

- **A task is a cycle row of kind `task`.** Everything that works on a cycle then works on a task unchanged: an
  agent bound to it, a run filed against it, the refusal of an unattributed run while it is active, and a 1.1.0
  session attributed to it.
- **The kind is held on the queue entry and on the plan.** The board never reads a kind from an id prefix. The
  store goes to schema **v27**.
- **Ids are checked by kind.** `chore-plan` refuses an id that is not `CHORE-<PRJ>-NNN`, and `cr-plan` refuses an id
  that starts `CHORE-`. CR ids keep no shape check, as today.

## 5 The lifecycle

1. **File:** `chore-plan --chore CHORE-CRU-001 --title … --reason … --branch develop|release/X|hotfix/X --release X
   [--wave N | --unplanned] --task "…" [--task "…" …]`.
   - The entry is **PENDING**. The tasks are held with it, and no plan is open yet.
   - `--branch release/X` or `hotfix/X` requires `--release X`. A feature branch is refused (ruling 7).
   - `--unplanned` puts it in its release's Unplanned row (ruling 10).
2. **Start:** the first `task-activate` opens the chore's plan from its tasks. The entry is then **IN_PROGRESS**.
3. **Work:** `task-activate`, then `task-done --commit <sha> [--commit …]` or `task-skip --reason …`, in order.
   - `task-done` requires the commits the task made (the user, review). A task that commits nothing, such as a test
     run, says so with `--no-commit`.
   - `task-add --chore … --task "…"` appends a task to an open chore.
   - A task skip needs only a reason. It is not a plan change, so it never counts as one (§7).
4. **Close:** `chore-close` once every task is done or skipped.
   - No gate is checked.
   - The chore's commits are the ones its tasks named, so work committed alongside it by others is never counted.
     The client checks their paths against the declared deliverable paths and files `chore-closed` with the paths
     they touched. The board flags a chore that touched one (ruling 4).
   - The entry is **COMPLETED**.
5. **Void:** `chore-void --reason …` drops a chore that was never started, as `cr-void` drops a CR.

## 6 `next`, the waves and the lanes

- **The lane guard.** A lane holds one open item, a CR or a chore. An open chore refuses a CR's plan-file on its
  lane, and an open CR refuses a chore's first `task-activate`.
- **`next`** returns the first actionable entry in seq order, CR or chore. For a chore its help names
  `task-activate`, not `plan-file`. Unplanned chores are never returned.
- **The wave guard.**
  - A pending planned chore keeps its wave unfinished, so a later wave is out of order until it closes.
  - An open chore holds its lane as an open CR does.

## 7 What chores stay out of

| Read | Chores |
|---|---|
| velocity, burndown, forecast | left out (ruling 5); an unpointed chore never makes a forecast `unpointed` |
| plan changes (a CR's repairs) | left out; a task added or skipped is not a defect |
| a release's CRs (`derivedReleaseCrs`, `crsChecked`, `crs-differ`) | left out; listed apart as the release's chores |
| History's CR count and pending count | left out; shown in the Maintenance group |
| `release.sh`'s CR regex | already leaves `CHORE-` ids out; no change |

## 8 The release a chore belongs to

- **Planned:** the release it was filed into.
- **Unplanned:** `release/X` or `hotfix/X` gives X. `develop` gives the next unshipped release, as History already
  places work.
- A chore on `release/X` or `hotfix/X` merges with that branch. A chore on develop ships in the next release cut
  from it.

## 9 How the board shows it

- **Roadmap:** a chore row in its wave, marked *chore*, with tasks done out of tasks listed instead of points. A
  release's Unplanned row lists its unplanned chores.
- **Now:** the open chore is the lane's card, as an open CR is: its title, reason and branch, and its task list with
  the active task live.
- **History:** each release has a Maintenance group listing all its chores, with their tasks and any deliverables
  flag.
- **Release notes:** a `### Maintenance` section, one line per chore that touched a notes path: `- title (CHORE-…)`.
- **The repository note** (ruling 6) is optional: `chore-note` writes the chore's title, reason, branch and tasks as
  Markdown. Nothing requires it.

## 10 The deliverables declaration

```toml
[chore]
deliverables = ["src/**", "clients/**", "public/**", "scripts/**"]
notes = ["docs/**", "README.md", "RUNBOOK.md", "src/**", "clients/**", "public/**"]
```

- Git-style globs, anchored at the repository root, matched as the gate's scope map matches.
- `deliverables` drives the flag. With none declared, no chore is flagged. The flag is advisory and never refuses.
- `notes` decides which chores the drafted release notes list. With none declared, the notes list no chore.
- The check runs in the client. The board receives only the touched paths, as it receives a gate's scope selection.

## 11 The surfaces to change

- **Store:** schema v27 for the kind, the chore's reason and branch, and the task commits.
- **API:** the chore routes; the kind on the queue, the plans and the status; the lane guard, the wave guard,
  `next`, the analytics, the release's CRs and History.
- **Clients:** the verbs in a sibling module, `_crucible_chore.py`, registered once for all seven clients.
  `_crucible_axi.py` stays under its 9,120-line ceiling, with about 440 lines left.
- **UI:** the roadmap chore row and Unplanned row, Now's chore card, History's Maintenance group.
- **Docs:** the RUNBOOK (filing, lanes, a release's CRs, the schema, starting a release), the README's lane section,
  `clients/STATUS-CONTRACT.md`, the client help and the board's hints, and RELEASING.md's housekeeping chore.
- **Outside the repository:** the `crucible` and `model-b` skills. Model B updates its own after 1.2.0 ships
  (#1909).

## 12 Proposed CRs (1.2.0, one wave)

1. **A chore is filed and its tasks are followed:** the store, `chore-plan`, the task verbs, `task-add`,
   `chore-void`, the lane and wave guards, and `next`.
2. **A chore closes with its deliverables flag and stays out of the scored reads:** `chore-close`, `chore-closed`,
   the `[chore]` declaration, the release a chore belongs to, and the analytics and release-CR exclusions.
3. **The board shows chores:** the roadmap rows, Now's chore card, History's Maintenance group.
4. **The release notes list a release's noticeable chores:** the Maintenance section from the `notes` paths,
   `chore-note`, and RELEASING.md's housekeeping chore.

## 13 Rulings from the review (the user, 2026-12-20)

1. **One open item per lane**, a CR or a chore, never both (ruling 8; reversed in the storyboard review of F37).
2. **`task-add` and `chore-void` are added.** Model B is told, with the hotfix branches, once this DN is approved.
3. **`task-done` requires `--commit`** (or `--no-commit`); the chore's commits are the ones its tasks named.
4. **`chore-note` is built in 1.2.0.**
5. **Hotfix branches** take chores, planned or unplanned (ruling 7).
6. **The release's housekeeping chore is never filed automatically** (Crucible never acts, PRD §1). `release.sh
   start` prints a hint naming `chore-plan`, and the orchestrator files the chore.
7. **The notes list only noticeable chores** (Model B #1913): those whose named commits touched a declared `notes`
   path. History still lists every chore (ruling 14).

## 14 Non-goals

- A gate, RED/GREEN/VERIFY, or points for a chore.
- Refusing a chore that touched a deliverable.
- Chores on feature branches.
- Filing the release's housekeeping chore automatically; `release.sh start` only hints.
