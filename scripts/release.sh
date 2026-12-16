#!/bin/bash

################################################################################
# release.sh
#
# CR-CRU-041 §S3 + §S5 — branch-gated release driver for Crucible.
#
# Wraps the git-flow release/hotfix finish + the Test-PyPI rehearsal dispatch
# behind a small, branch-aware CLI so a release step cannot be triggered from
# the wrong branch, and so the two release-day footguns (a manual manifest left
# at the previous version, and a missing `gitflow.prefix.versiontag`) are caught
# as preflights instead of after the merge has already happened.
#
# Subcommands:
#   start <X.Y.Z>        git flow release start, then record the release's start
#                        in Crucible (release-start, at the new branch's HEAD).
#   set-version <X.Y.Z>  Format-preservingly rewrite + commit package.json.
#   checkpoint           gh workflow run release.yml --ref <branch>.
#   finish <X.Y.Z>       Preflight guards in this order: ceremony identity,
#                        release notes (CHANGELOG.md at HEAD carries a dated
#                        section for X.Y.Z), then align + commit the manifest
#                        and check it, then the tag-prefix check; then git flow
#                        finish + push. NOTE: the alignment write/commit is
#                        real even under --dry-run (it must precede the merge);
#                        only the git-flow finish and the push are gated.
#                        The checks after the alignment are release_checks,
#                        the same function `check` runs.
#   check <X.Y.Z>        Run the release checks (release_checks) and nothing
#                        else: release notes, committed package.json version,
#                        tag prefix, install guide. Needs no agent; writes and
#                        commits nothing.
#   status               Print current branch + tag-derived version.
#
# Usage: ./scripts/release.sh <subcommand> [args] [--dry-run] [--verbose] [-h|--help]
################################################################################

set -euo pipefail

# ============================================================================
# Configuration & Defaults
# ============================================================================

# Exit codes
EXIT_SUCCESS=0
EXIT_ERROR=1
EXIT_USAGE=2
# CR-CRU-086 §S2 — the client's REFUSED-repair status (its EXIT_REPAIR_REFUSED):
# it wrote nothing, on purpose, and said why. Neither recorded nor failed.
EXIT_REFUSED=3
# CR-CRU-130 §S2 — the ceremony could not DATE the release it is reporting, so
# it reported nothing. Its own code, because it is neither a transport failure
# nor a server refusal: nothing was even attempted, and the remedy is a git
# one. See `emit_release_milestone`.
EXIT_UNDATED=4

# Script variables (set via argument parsing)
SUBCOMMAND=""
VERSION=""
DRY_RUN=false
VERBOSE=false
# CR-CRU-080 §S1 — the ceremony's Crucible identity, from `--agent <id>`. Empty
# means "not given on the command line"; ceremony_agent() then falls back to
# $CRUCIBLE_AGENT.
AGENT=""
# CR-CRU-081 §S3 — the OPT-IN provenance repair, from `--repair-provenance`.
# Default false, and there is deliberately no environment fallback: a release
# record that CR-CRU-080 §S3 made immutable may only be corrected because this
# run's own command line asked for it.
REPAIR_PROVENANCE=false

# ============================================================================
# Helper Functions
# ============================================================================

# Print error message to stderr and exit
error() {
    echo "ERROR: $1" >&2
    exit "${2:-$EXIT_ERROR}"
}

# Print info message (to stderr to not interfere with stdout contracts)
info() {
    echo "$1" >&2
}

# Print debug message (only if verbose)
debug() {
    if [ "$VERBOSE" = true ]; then
        echo "DEBUG: $1" >&2
    fi
}

# Show usage information (to stdout)
usage() {
    cat <<'EOF'
Usage: release.sh <subcommand> [args] [--agent <agentId>] [--dry-run] [--verbose] [-h|--help]

Branch-gated release driver for Crucible.

Subcommands:
  start <X.Y.Z>     Cut the release branch (git flow release start X.Y.Z), then
                    record the release's start in Crucible through the repo
                    client: release-start --label X.Y.Z --commit <the new
                    branch's HEAD>, under the ceremony identity (--agent or
                    $CRUCIBLE_AGENT, refused at preflight without one). The
                    release must already be proposed (release-propose). If git
                    flow fails, nothing is recorded; if the board refuses the
                    record, the branch stays, the refusal is printed, and the
                    exit is non-zero. Run it on develop.

  set-version <X.Y.Z>
                    Rewrite the manual manifest version to X.Y.Z and commit it.
                    Allowed only on release/* or hotfix/* branches.
                    Touches: package.json (format-preserving). The Python
                    version is hatch-vcs tag-derived and is never hand-edited.

  checkpoint        Dispatch the Test-PyPI rehearsal workflow for the current
                    branch. Allowed only on release/* or hotfix/* branches.
                    Runs: gh workflow run release.yml --ref <branch>

  gate <X.Y.Z>      Run the release gate on the release branch, through the
                    repo's bun client: release-gate --release X.Y.Z --agent
                    <id>, under the ceremony identity (--agent or
                    $CRUCIBLE_AGENT, refused at preflight without one). Prints
                    the client's answer and exits with its code. Allowed only
                    on release/* (a hotfix runs no release gate).

  finish <X.Y.Z>    Run the preflight guards in this order: ceremony identity
                    (--agent or $CRUCIBLE_AGENT), release notes (CHANGELOG.md
                    at HEAD must carry a non-empty '## [X.Y.Z] - YYYY-MM-DD'
                    section), and on release/* the release gate (its newest run
                    for X.Y.Z, read through the repo client's release-gate
                    --status, must have passed on HEAD; fix: scripts/release.sh
                    gate X.Y.Z) — all refuse before anything is written — then
                    align package.json to X.Y.Z (committing it, so it lands on
                    the merge; real even under --dry-run, and no separate
                    set-version run is needed) and check it, then the tag
                    prefix check (gitflow.prefix.versiontag). Then finish the
                    git-flow release/hotfix and push master + develop + tags.
                    Allowed only on release/* or hotfix/*. The checks after
                    the alignment are the ones `check` runs.

  check <X.Y.Z>     Run the release checks finish makes, and nothing else:
                    the release notes (CHANGELOG.md at HEAD), package.json as
                    committed at HEAD stating X.Y.Z (fix: scripts/release.sh
                    set-version X.Y.Z), the tag prefix
                    (gitflow.prefix.versiontag set and empty), and the install
                    guide (every crucible-axi command in README.md's
                    install-guide regions accepted by crucible_axi.cli's
                    parser; parsed, never run). Needs no agent; writes and
                    commits nothing; exits non-zero on the first failing
                    check. Allowed only on release/* or hotfix/*.

  status            Print the current branch and the derived version
                    (git describe --tags). Tags are bare SemVer (X.Y.Z).
                    Exit 0.

  backfill-releases
                    Retroactively record every already-shipped release as a
                    `release` milestone in Crucible, from the repo's bare-SemVer
                    tags (git tag + git rev-list -1 <tag>). Prints a per-tag
                    result and a final `N/M recorded` tally, and warns-not-fails
                    on a reporting error. Idempotent: the server collapses a
                    repeated (type, label, commit) release onto the row it
                    already holds (CR-CRU-080 §S3). Exit 0.
                    Add --repair-provenance to CORRECT the records already
                    held instead of replaying them (CR-CRU-081 §S3).

A release's CRs:
                    The board derives them: the CRs cr-plan assigned to the
                    release that were merged and closed. The CR ids this
                    script finds in the tag range are passed as --crs, only
                    as a cross-check: the board never stores them, and a
                    difference prints as `milestone: warning — ...`.

Options:
  --agent <agentId> The Crucible identity the release report is attributed to.
                    Falls back to $CRUCIBLE_AGENT when the flag is absent; the
                    flag wins when both are present. REQUIRED for `finish` and
                    `backfill-releases` — both refuse at preflight without one,
                    because the client has no identity fallback (CR-CRU-057) and
                    a report with no identity silently records nothing.
  --repair-provenance
                    Correct an already-recorded release's provenance
                    (`releasedAt` + its packages) from the repo's
                    CURRENT ancestry, instead of replaying the record the
                    server holds. Opt-in and non-default, because CR-CRU-080
                    §S3 made release records immutable: version, commit and the
                    row itself are never touched when the tag's commit matches
                    the record a repair corrects, and a repair changes nothing
                    when the stored provenance is already correct
                    (CR-CRU-081 §S3).
                    A tag whose commit matches no release the board holds for
                    that version is REFUSED (nothing written); record it first
                    without the flag.
  --dry-run         Print the commands that would run without executing them.
                    Preflight guards still run and still refuse.
  --verbose         Print debug output.
  -h, --help        Show this help and exit 0.
EOF
}

# Current branch name
current_branch() {
    git rev-parse --abbrev-ref HEAD
}

# Repo root, so the script is correct when invoked by an absolute path.
repo_root() {
    git rev-parse --show-toplevel
}

# The single manual manifest (the Python version is tag-derived).
manifest_path() {
    echo "$(repo_root)/package.json"
}

# Require the current branch to be release/* or hotfix/*; exit 2 otherwise.
# Echoes the branch name on success.
require_release_branch() {
    local branch
    branch="$(current_branch)"
    case "$branch" in
        release/*|hotfix/*)
            echo "$branch"
            ;;
        *)
            error "must be run on a release/* or hotfix/* branch (current: $branch)" "$EXIT_USAGE"
            ;;
    esac
}

# Derive the git-flow kind (release|hotfix) from the current branch prefix.
branch_kind() {
    local branch="$1"
    case "$branch" in
        release/*) echo "release" ;;
        hotfix/*) echo "hotfix" ;;
        *) error "cannot derive git-flow kind from branch: $branch" "$EXIT_USAGE" ;;
    esac
}

# Read the "version" value out of a JSON manifest.
read_manifest_version() {
    python3 - "$1" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as fh:
    data = json.load(fh)
print(data.get("version", ""))
PY
}

# Bring the manual manifest to $1, committing it if (and only if) that changed
# anything. The SINGLE write path for the manifest version — used by both
# `set-version` and `finish` (CR-CRU-061 §S7), so the two can never diverge.
#
# The rewrite is format-preserving: only the value of the "version" key is
# replaced, leaving every other byte untouched (no JSON re-serialization). A
# manifest with NO "version" key therefore matches nothing and is left alone —
# it genuinely cannot be aligned, and guard_manifest_version stays fatal for it.
#
# Idempotent: an already-aligned manifest produces no diff and no commit.
align_manifest_version() {
    local want="$1"
    local mf
    mf="$(manifest_path)"

    if [ ! -f "$mf" ]; then
        debug "align: no manifest at $mf; nothing to do"
        return "$EXIT_SUCCESS"
    fi

    python3 - "$mf" "$want" <<'PY'
import re
import sys

path, new_version = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as fh:
    text = fh.read()
text = re.sub(
    r'("version"\s*:\s*")[^"]*(")',
    lambda m: m.group(1) + new_version + m.group(2),
    text,
    count=1,
)
with open(path, "w", encoding="utf-8") as fh:
    fh.write(text)
PY

    git add "$mf"
    if git diff --cached --quiet; then
        info "package.json unchanged (no version value was rewritten to $want); nothing to commit"
        return "$EXIT_SUCCESS"
    fi
    git commit -q -m "chore(release): set package.json to $want"
}

# ============================================================================
# Preflight guards (both run BEFORE any git-flow/push command, and also under
# --dry-run, which is a true preflight rather than an execution skip).
# ============================================================================

# Guard (a): the manual manifest must carry the finish version. Since
# CR-CRU-061 §S7 `finish` aligns the manifest itself first, so this guard is an
# invariant the script maintains rather than a wall the operator hits — it fires
# only when the manifest genuinely CANNOT be aligned (e.g. no "version" key at
# all for the format-preserving rewrite to substitute).
guard_manifest_version() {
    local want="$1"
    local mf
    mf="$(manifest_path)"

    if [ ! -f "$mf" ]; then
        return "$EXIT_SUCCESS"
    fi

    local found
    found="$(read_manifest_version "$mf")"
    if [ "$found" != "$want" ]; then
        error "package.json version '$found' could not be aligned to the finish version '$want' — the manifest has no \"version\" key to rewrite; add one and retry" "$EXIT_ERROR"
    fi
}

# Guard (b) (CR-CRU-061 §S1, superseding CR-CRU-041 §S5): git-flow must be
# configured to cut BARE SemVer tags (X.Y.Z, no prefix). The setting lives in
# .git/config, which is not version-controlled, so it can only be asserted — a
# wrong prefix would cut a tag every publish guard rejects.
#
# 🚨 MEASURED: git-flow distinguishes UNSET from SET-TO-EMPTY. With the key
# UNSET, git-flow dies with "Fatal: Version tag not set"; with it explicitly set
# to the empty string it works and cuts bare tags. So the ONLY valid state is
# set-and-empty, and `git config --get`'s exit status (1 = key absent, 0 = key
# present, even with an empty value) is what tells the two apart — a plain
# `|| true` capture cannot.
guard_tag_prefix() {
    local prefix
    if ! prefix="$(git config --get gitflow.prefix.versiontag)"; then
        error 'gitflow.prefix.versiontag is UNSET (git-flow itself refuses to run in that state) — run: git config gitflow.prefix.versiontag ""' "$EXIT_ERROR"
    fi
    if [ -n "$prefix" ]; then
        error "gitflow.prefix.versiontag is '$prefix' (expected the empty string, for bare X.Y.Z tags) — run: git config gitflow.prefix.versiontag \"\"" "$EXIT_ERROR"
    fi
}

# Guard (c) (CR-CRU-080 §S1/§S2): the ceremony's Crucible identity, resolved
# EXPLICITLY — `--agent <id>` first, then the documented $CRUCIBLE_AGENT. There
# is deliberately no third source: $WORKFLOW_ROLE carries the track lane rather
# than an identity, and a filename- or role-derived default would plant a
# phantom row on the agent rail (CR-CRU-057). Echoes the identity, or nothing.
ceremony_agent() {
    if [ -n "$AGENT" ]; then
        echo "$AGENT"
        return 0
    fi
    echo "${CRUCIBLE_AGENT:-}"
}

# An absent identity is a PREFLIGHT refusal, not a warning after the fact: the
# client requires `--agent` and has no fallback, so a ceremony without one
# publishes a tag Crucible never learns about. Refusing here means the operator
# finds out BEFORE the tag exists, when it is still free to fix.
guard_agent_identity() {
    if [ -n "$(ceremony_agent)" ]; then
        return 0
    fi
    error "no Crucible identity for the release report — pass --agent <agentId> or set \$CRUCIBLE_AGENT. There is no fallback and no default (CR-CRU-057), and a release reported without one records nothing." "$EXIT_ERROR"
}

# Guard (d): the release's notes must be COMMITTED and DATED before anything is
# written. The tag and the workflow's create-release both see CHANGELOG.md as
# committed, so it is read at HEAD — never the working tree or the index — and
# through the one extractor (release-notes.sh, beside this script; located
# relative to this file rather than the repo root). The first line beginning
# `## [X.Y.Z]` is the heading the extractor reads, so that is the one whose
# date is checked; a refusal commits nothing, under --dry-run too.
guard_release_notes() {
    local want="$1"
    local script_dir extractor changelog heading rest client
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
    extractor="$script_dir/release-notes.sh"
    client="$(repo_root)/clients/python-crucible.py"
    local refusal="no committed, dated release notes for $want — CHANGELOG.md at HEAD must carry a '## [$want] - YYYY-MM-DD' heading with notes under it. Write the notes AND commit them on the release branch before finish (RELEASING.md step 3). Draft the section from the board with: python3 $client release-notes --release $want --format markdown — then edit and sort it before committing."

    # A missing extractor is its own refusal: blaming the notes would send the
    # operator to fix a CHANGELOG.md that is already right.
    if [ ! -f "$extractor" ] || [ ! -r "$extractor" ]; then
        error "the release-notes extractor release-notes.sh is missing — it was not found beside release.sh, and finish reads the notes only through it. Restore scripts/release-notes.sh before finish." "$EXIT_ERROR"
    fi

    # The changelog is fed to each reader as a here-string, never through a
    # pipe: a reader that stops at its first match would otherwise leave the
    # writer to die of SIGPIPE under pipefail once the file outgrows the pipe.
    if ! changelog="$(git show HEAD:CHANGELOG.md 2>/dev/null)"; then
        error "$refusal" "$EXIT_ERROR"
    fi

    heading="$(awk -v tag="$want" '
        { gsub(/\r/, "") }
        index($0, "## [" tag "]") == 1 { print; exit }
    ' <<<"$changelog")"
    rest="${heading#"## [$want]"}"
    if [ -z "$heading" ] || ! printf '%s\n' "$rest" | grep -Eq '^ - [0-9]{4}-[0-9]{2}-[0-9]{2}[[:space:]]*$'; then
        error "$refusal" "$EXIT_ERROR"
    fi

    if ! bash "$extractor" "$want" - <<<"$changelog" >/dev/null; then
        error "$refusal" "$EXIT_ERROR"
    fi
}

# Guard (e): package.json as COMMITTED at HEAD states the release's version.
# The tag is cut from HEAD, so a version only in the working tree does not
# count. No committed package.json has nothing to check. A committed one that
# is empty, is not JSON or states no version is refused by name: the reader
# prints what is wrong and exits non-zero, never a traceback.
guard_committed_version() {
    local want="$1"
    local committed found status=0
    if ! committed="$(git show HEAD:package.json 2>/dev/null)"; then
        return "$EXIT_SUCCESS"
    fi
    found="$(python3 -c '
import json, sys
want = sys.argv[1]
text = sys.stdin.read()
if not text.strip():
    print("is empty - write the manifest with a \"version\": \"%s\" key and commit it" % want)
    sys.exit(1)
try:
    manifest = json.loads(text)
except ValueError as exc:
    print("is not JSON (%s) - repair it and commit it" % exc)
    sys.exit(1)
version = manifest.get("version") if isinstance(manifest, dict) else None
if not isinstance(version, str):
    print("states no version - add a \"version\": \"%s\" key and commit it" % want)
    sys.exit(1)
print(version)
' "$want" <<<"$committed")" || status=$?
    if [ "$status" -ne "$EXIT_SUCCESS" ]; then
        error "package.json at HEAD ${found:-could not be read}" "$EXIT_ERROR"
    fi
    if [ "$found" != "$want" ]; then
        error "package.json at HEAD states version '$found', not the release's '$want' — run: scripts/release.sh set-version $want" "$EXIT_ERROR"
    fi
}

# Guard (f): every crucible-axi command in README.md's install-guide regions is
# one the repository's own crucible_axi.cli parser accepts. The commands are
# parsed by install-guide-check.py (beside this script), never run. The tag is
# cut from HEAD, so README.md is read as committed there, like the notes and
# the version: a fix only in the working tree does not count. No committed
# README.md has nothing to check.
guard_install_guide() {
    local script_dir root committed readme refused status=0
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
    root="$(repo_root)"
    if ! committed="$(git show HEAD:README.md 2>/dev/null)"; then
        return "$EXIT_SUCCESS"
    fi
    readme="$(mktemp)"
    printf '%s\n' "$committed" >"$readme"
    refused="$(python3 "$script_dir/install-guide-check.py" "$root" "$readme")" || status=$?
    rm -f "$readme"
    if [ "$status" -ne "$EXIT_SUCCESS" ]; then
        error "the install guide in README.md names a crucible-axi command the CLI refuses:
$refused" "$EXIT_ERROR"
    fi
}

# The release checks, in one place: `check` runs them alone, and `finish` runs
# them after aligning the manifest. The first failing check exits non-zero.
release_checks() {
    local want="$1"
    guard_release_notes "$want"
    guard_committed_version "$want"
    guard_tag_prefix
    guard_install_guide
}

# ============================================================================
# Subcommand implementations
# ============================================================================

# Run the release checks and nothing else: no agent, no write, no commit.
cmd_check() {
    local branch
    branch="$(require_release_branch)"
    debug "check on branch: $branch"

    if [ -z "$VERSION" ]; then
        error "check requires a version: release.sh check <X.Y.Z>" "$EXIT_USAGE"
    fi

    release_checks "$VERSION"
    info "release checks passed for $VERSION"
}

# Rewrite the manual manifest version to $VERSION and commit it.
# Branch-gated (release/* or hotfix/* only) and version-validated (X.Y.Z).
cmd_set_version() {
    local branch
    branch="$(require_release_branch)"
    debug "set-version on branch: $branch"

    # Validate the version string (must be exactly X.Y.Z).
    if [ -z "$VERSION" ] || ! printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
        error "set-version requires a version X.Y.Z (got: '$VERSION')" "$EXIT_USAGE"
    fi

    local mf
    mf="$(manifest_path)"

    if [ "$DRY_RUN" = true ]; then
        echo "set-version: would set version to $VERSION in:"
        if [ -f "$mf" ]; then
            echo "  $mf"
        else
            echo "  (no manifest found)"
        fi
        return "$EXIT_SUCCESS"
    fi

    if [ ! -f "$mf" ]; then
        info "set-version: no manifest found; nothing to do"
        return "$EXIT_SUCCESS"
    fi

    align_manifest_version "$VERSION"
}

cmd_checkpoint() {
    local branch
    branch="$(require_release_branch)"

    local gh_cmd="gh workflow run release.yml --ref $branch"

    if [ "$DRY_RUN" = true ]; then
        echo "$gh_cmd"
        return "$EXIT_SUCCESS"
    fi

    debug "dispatching: $gh_cmd"
    gh workflow run release.yml --ref "$branch"
}

# CR-CRU-074 §S2 — report the shipped release to Crucible, through the repo
# client (never a bare curl). Called ONLY after `git push … --tags` has
# published the tag, so a recorded release always corresponds to a tag the
# remote actually received. The version is the TAG's bare SemVer and the commit
# is the tagged sha — never a value guessed from the CLI argument. A reporting
# failure (including an absent/malformed tag) must NOT fail the release, since
# the tag is already public: warn, naming the version, and return success.
report_release() {
    local tag prefix version sha

    if ! tag="$(git describe --tags --abbrev=0 2>/dev/null)" || [ -z "$tag" ]; then
        info "WARN: could not read the release tag; release $VERSION was NOT reported to Crucible"
        return "$EXIT_SUCCESS"
    fi

    # Strip the git-flow versiontag prefix (guarded to empty) to get bare SemVer.
    prefix="$(git config --get gitflow.prefix.versiontag 2>/dev/null || true)"
    version="${tag#"$prefix"}"

    if ! printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
        info "WARN: release tag '$tag' is not bare SemVer; release $VERSION was NOT reported to Crucible"
        return "$EXIT_SUCCESS"
    fi

    if ! sha="$(git rev-list -n 1 "$tag" 2>/dev/null)" || [ -z "$sha" ]; then
        info "WARN: could not resolve the commit for tag '$tag'; release $version was NOT reported to Crucible"
        return "$EXIT_SUCCESS"
    fi

    # CR-CRU-080 §S2/AC3 — non-fatal AFTER publication: the tag is already
    # public, so a transport failure warns (with its recovery command, printed
    # by the reporter) and the ceremony still exits successfully.
    #
    # CR-CRU-130 §S2 — with ONE exception, and it is not a hole in that rule.
    # The tolerance exists so a REPORTING failure cannot unpublish a release;
    # it does not exist so a DEGRADED RECORD can pass for a good one. A release
    # the ceremony could not date was never sent, and the store holding no
    # record is recoverable while a store holding an undated one is not — the
    # date is gone the moment nobody is told. So that status alone survives the
    # `|| true` and the ceremony exits non-zero, having published the tag and
    # named the remedy.
    local reported=0
    emit_release_milestone "$version" "$sha" || reported=$?
    # CR-CRU-081 §S2 — same tally on the live path: an incomplete `crs` must be
    # visible at the moment it is produced, not only in a backfill.
    report_unplaceable_crs
    if [ "$reported" -eq "$EXIT_UNDATED" ]; then
        return "$EXIT_ERROR"
    fi
    return "$EXIT_SUCCESS"
}

# CR-CRU-080 §S4 — WHEN a release shipped: the commit date of the commit its tag
# points at, in epoch SECONDS (git's `%ct`). This is deliberately NOT the ingest
# time Crucible stamps when the report lands — that is when the release was
# RECORDED, which is why the three hand-backfilled releases all claimed the
# backfill's own minute while their tags were days older. Empty when git cannot
# answer, in which case nothing is reported rather than a guessed date.
release_ship_date() {
    git log -1 --format=%ct "$1" 2>/dev/null || true
}

# CR-CRU-084 §S1/AC1 — WHAT a release delivers: the two artifacts every
# Crucible release publishes, as the client's `registry:name:version` entries.
#
# The coordinates live HERE and only here — the registries and the two package
# names are fixed properties of this project, not something to discover. The
# ceremony DECLARES them: it never asks PyPI, npm or CI whether a publish
# happened (§S1 Non-goals — at `finish` no artifact exists yet, the publish
# jobs run afterwards, and the gate ladder before `finish` is the assurance).
#
# AC2 is structural rather than compared: both entries are stamped with the
# caller's `$1`, which is the TAG's bare SemVer the release record itself is
# built from, so a per-artifact version has no second input to diverge from.
release_packages() {
    local version="$1"
    printf 'pypi:crucible-axi:%s,npm:@anthill-tec/crucible-server:%s' \
        "$version" "$version"
}

# CR-CRU-081 §S1 — the release tags in ship order: bare SemVer only (a
# v-prefixed or non-release tag is never a release), version-sorted, so
# "the EARLIEST tag containing a commit" is well defined.
release_tags() {
    git tag 2>/dev/null \
        | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' \
        | sort -V || true
}

# CR-CRU-081 §S1 — the CR → landing-sha map the project ALREADY keeps: every
# CLOSED plan's `merge.commit`, read through the client's `landings` verb (§S9:
# the closed plans, each with the merge commit it recorded, as one JSON object
# under `--format json`). One line per closed plan, `<cr> <sha>`, with the sha
# absent when the plan recorded none. No DB access, and — the whole point of
# CR-CRU-081 — no prose parsed.
#
# Tolerant by construction: an unreachable or failing client, or output that is
# not the expected JSON object, yields NO lines, so provenance is simply omitted
# rather than invented. A release is published before it is reported and must
# never fail on its own provenance.
plan_merge_map() {
    local client
    client="$(repo_root)/clients/python-crucible.py"

    python3 "$client" landings --format json 2>/dev/null \
        | python3 -c '
import json, re, sys
try:
    rows = json.load(sys.stdin).get("landings") or []
except (ValueError, AttributeError):
    rows = []
for row in rows if isinstance(rows, list) else []:
    if not isinstance(row, dict):
        continue
    cr = row.get("cr")
    if not isinstance(cr, str) or not re.fullmatch(r"CR-[A-Z]+-[0-9]+", cr):
        continue
    sha = row.get("mergeCommit")
    print(cr, sha if isinstance(sha, str) else "")
' 2>/dev/null \
        | sort -u || true
}

# CR-CRU-081 §S1 — the EARLIEST bare-SemVer tag whose history contains `sha`
# (`git merge-base --is-ancestor`, the ancestry primitive itself), or EMPTY when
# no tag contains it. Empty is not a gap: it is a CR that landed after the
# newest tag and has simply not shipped yet.
earliest_tag_containing() {
    local sha="$1" tag

    while IFS= read -r tag; do
        [ -n "$tag" ] || continue
        if git merge-base --is-ancestor "$sha" "$tag" >/dev/null 2>&1; then
            printf '%s\n' "$tag"
            return "$EXIT_SUCCESS"
        fi
    done < <(release_tags)

    return "$EXIT_SUCCESS"
}

# CR-CRU-081 §S1 — WHAT a release shipped: every CR whose RECORDED landing
# commit is an ancestor of this tag and of no earlier one, comma-separated for
# the client's `--crs`.
#
# This replaces CR-CRU-080 §S4's scan of MERGE-COMMIT SUBJECTS, which silently
# dropped every CR that landed by fast-forward or squash (measured: CR-CRU-021
# and CR-CRU-023 shipped in 0.1.0 and appeared in no release's `crs`). Ancestry
# is exact and text-independent (AC6): nothing here reads a commit message.
#
# Attributing to the EARLIEST containing tag keeps the per-release sets a
# partition (CR-080 AC10), which holds even when the tags are not one straight
# ancestry chain.
#
# Git is still the half only the repo can answer; which of these ids the project
# actually REGISTERED is the queue's half, intersected in the client on this
# side of the wire, so git never enters the server's path.
release_crs() {
    local version="$1" cr sha
    local -a shipped=()

    while read -r cr sha; do
        [ -n "$sha" ] || continue
        if [ "$(earliest_tag_containing "$sha")" = "$version" ]; then
            shipped+=("$cr")
        fi
    done < <(plan_merge_map)

    [ "${#shipped[@]}" -gt 0 ] || return "$EXIT_SUCCESS"
    printf '%s\n' "${shipped[@]}" | sort -u | paste -sd, - || true
}

# CR-CRU-081 §S2 — the project's registered CR QUEUE and its `cr-merged` landing
# markers, read through the client's `queue` verb (one call, both sources) as
# ONE JSON object under `--format json`. The queue is what says which CR ids
# the project ever filed; the two landing sources together say which of them
# Crucible knows the landing of.
#
# Tolerant exactly as `plan_merge_map` is: an unreachable or failing client
# yields NO output, so the ceremony reports what it can rather than failing on
# its own reporting — a published release must never be blocked by a gap in the
# report about it.
queue_read() {
    python3 "$(repo_root)/clients/python-crucible.py" queue --format json 2>/dev/null || true
}

# The ONE parser of the `queue` JSON object on stdin, in the style of
# `plan_merge_map`: the object is parsed as JSON, never split on commas (a
# quoted title holding a comma would shift every field after it). `$1` names
# which ids to print, one per line:
#
#   queued   — every queue row's CR id, except a row whose `lifecycle` is VOID
#              or SUPERSEDED: that work is not happening, or happens under its
#              successor, so it is not queued work;
#   merged   — the CR ids `crMerged` lists;
#   named    — the CR ids of live rows whose derived `status` is
#              `COMPLETED_UNTRACKED` (see `release_named_crs`).
#
# Empty or non-JSON input, or an object without the expected keys, yields NO
# lines — the same tolerance every reader here keeps.
queue_json_crs() {
    python3 -c '
import json, re, sys
mode = sys.argv[1]
try:
    doc = json.load(sys.stdin)
except ValueError:
    doc = None
if not isinstance(doc, dict):
    doc = {}
def is_cr(value):
    return isinstance(value, str) and re.fullmatch(r"CR-[A-Z]+-[0-9]+", value) is not None
if mode == "merged":
    ids = doc.get("crMerged")
    for cr in ids if isinstance(ids, list) else []:
        if is_cr(cr):
            print(cr)
    sys.exit(0)
rows = doc.get("queue")
for row in rows if isinstance(rows, list) else []:
    if not isinstance(row, dict) or not is_cr(row.get("cr")):
        continue
    if row.get("lifecycle") in ("VOID", "SUPERSEDED"):
        continue
    if mode == "named" and row.get("status") != "COMPLETED_UNTRACKED":
        continue
    print(row["cr"])
' "$1" 2>/dev/null \
        | sort -u || true
}

# The CR ids the queue holds as live work, one per line, from a `queue` JSON
# object on stdin — VOID and SUPERSEDED rows excluded.
queued_crs() {
    queue_json_crs queued
}

# The CR ids a `cr-merged` milestone covers — the SECOND landing source — from
# the same JSON object, one per line.
cr_merged_crs() {
    queue_json_crs merged
}

# CR-CRU-129 §S4 — the CR ids some STORED release record NAMES while Crucible
# holds no plan that is evidence of work, from the same `queue` JSON object,
# one per line. This is a DIRECT read of stored release membership: the board
# derives `COMPLETED_UNTRACKED` from `listReleases(...).crs` itself (src/store.ts,
# `statusFor` — "no plan at all, or only abandoned ones, and some release's
# `crs` names it"), so the ceremony asks the store what it holds rather than
# inferring it from what this run happened to be refused.
#
# That difference is the whole point. The evidence used to be the ids the
# SERVER refused to let a replay drop, which is populated ONLY by a 409 — and
# `cmd_finish` replays just the NEW label while the shrink guard is scoped per
# label, so on the live `finish` path nothing could ever be refused and every
# unplaceable CR was reported as "nothing is lost", including a genuinely
# evicted one. A read of the records themselves answers on every path.
#
# The predicate is exact, and the report's wording is held to it: a CR is in
# here iff a stored release names it AND Crucible holds no plan that is
# evidence of work. A CR with an OPEN plan is therefore never in here — it is
# in-flight work rather than a record whose landing evidence is gone — which is
# why the never-landed line claims only "no stored release record names them as
# shipped-without-one" rather than "no release record names them".
#
# A row whose `lifecycle` is VOID or SUPERSEDED is never in here either, even
# when a release names it: that work is not happening, or happens under its
# successor, so it is neither evicted nor never-landed — `queued_crs` drops it
# too, and the report names it in no list.
#
# Tolerant like every other reader here: no JSON object, no ids, and the caller
# reports the class it can still tell.
release_named_crs() {
    queue_json_crs named
}

# CR-CRU-081 §S2 — name and COUNT the CRs ancestry could not place, in the TWO
# distinct classes §S2 defines, so "tracked, but the landing sha is missing" is
# never read as "Crucible has no record of this CR landing at all":
#
#   1. a plan that is CLOSED (the CR landed) yet records no merge commit, so
#      there is no sha to test ancestry against;
#   2. a CR the project QUEUED for which no landing record exists at any source
#      — no closed plan, and no `cr-merged` milestone either. This is the class
#      that was invisible: ancestry cannot place such a CR and nothing reported
#      it, so 0.1.0's provenance shrank from 58 CRs to 51 in total silence.
#
# CR-CRU-129 §S4 — and class 2 is itself TWO facts that demand opposite
# responses, reported apart because the 2026-09-13 run printed `15 unplaceable`
# over both and neither could be acted on:
#
#   2a. the landing evidence was EVICTED — a stored release record NAMES the
#       CR, so it demonstrably shipped, yet nothing survives to say where. That
#       is DATA LOSS: something Crucible held is gone, and the ids are worth
#       chasing back into the store.
#   2b. the CR NEVER landed — no record names it anywhere. Nothing is lost,
#       because nothing was ever recorded; it is simply queued work.
#
# The evidence for 2a is `release_named_crs`: a DIRECT read of what the stored
# release records name, taken from the same `queue` JSON object this function
# already fetches. It answers on EVERY path, which the previous evidence did
# not — that was the set of ids a replay had been refused, populated only by a
# 409, and `cmd_finish` replays only the NEW label against a guard scoped per
# label, so on the live `finish` path the partition was inert and every
# unplaceable CR was reported as "nothing is lost" whether or not a record
# named it. A report that claims more than it verified is worse than a silent
# one, so the claim is now made against the records themselves.
#
# Each class is counted and described SEPARATELY, on its own line, with disjoint
# id sets — one shared total would re-create exactly the confusion §S2 names.
#
# Reporting places nothing: a named CR stays absent from every release's `crs`,
# because Crucible genuinely does not know where it landed and inventing a
# placement would be fabrication.
#
# A CR whose sha IS recorded but precedes no tag is in NEITHER class: it landed
# after the newest tag, which is placement, not a gap.
report_unplaceable_crs() {
    local cr sha queue_out tracked="" merged="" named=""
    local -a missing_sha=() evicted=() never_landed=()

    while read -r cr sha; do
        [ -n "$cr" ] || continue
        tracked="$tracked $cr"
        [ -n "$sha" ] || missing_sha+=("$cr")
    done < <(plan_merge_map)

    queue_out="$(queue_read)"
    merged=" $(printf '%s\n' "$queue_out" | cr_merged_crs | paste -sd' ' -) "
    named=" $(printf '%s\n' "$queue_out" | release_named_crs | paste -sd' ' -) "
    while IFS= read -r cr; do
        [ -n "$cr" ] || continue
        [[ " $tracked " != *" $cr "* ]] || continue
        [[ "$merged" != *" $cr "* ]] || continue
        # CR-CRU-129 §S4 — class 2 splits on ONE question: does a stored
        # release record NAME this CR? If it does, the CR demonstrably shipped
        # and only the evidence of WHERE is gone — data loss, and the class
        # this project's own 0.1.0 lost nine CRs to. If no record names it,
        # nothing was lost because nothing was ever recorded.
        if [[ "$named" == *" $cr "* ]]; then
            evicted+=("$cr")
        else
            never_landed+=("$cr")
        fi
    done < <(printf '%s\n' "$queue_out" | queued_crs)

    if [ "${#missing_sha[@]}" -gt 0 ]; then
        info "provenance: ${#missing_sha[@]} unplaceable CR(s) — tracked, but the landing sha is missing: the plan is closed and records no merge commit, so there is no commit to test ancestry against: ${missing_sha[*]}"
    fi
    if [ "${#evicted[@]}" -gt 0 ]; then
        info "provenance: ${#evicted[@]} unplaceable queued CR(s) — landing evidence EVICTED: a stored release record NAMES them, so they shipped, yet no landing record survives at any source (no closed plan, no cr-merged record). This is DATA LOSS, not a gap: ${evicted[*]}"
    fi
    if [ "${#never_landed[@]}" -gt 0 ]; then
        info "provenance: ${#never_landed[@]} unplaceable queued CR(s) — NEVER landed: Crucible holds no landing record for them at any source (no closed plan, no cr-merged record) and no stored release record names them as shipped-without-one, so nothing is lost: ${never_landed[*]}"
    fi
}

# The SINGLE release-report path: report one (version, sha) pair as a `release`
# milestone through the repo client (never a bare curl), declaring the
# ceremony's identity (CR-CRU-080 §S1) — the client requires it and has no
# fallback, so a report without one posts nothing.
#
# Idempotent: the server collapses a repeated (type, label, commit) release onto
# the row it already holds (CR-CRU-080 §S3). It did NOT do so before — the
# comment that used to claim it here was false, and a re-run of the backfill
# duplicated every release.
#
# CR-CRU-080 §S4 — the SAME single path also carries the release's provenance:
# when it shipped and what it shipped, each reported only when git actually
# answered, so an unanswerable field is omitted rather than invented.
#
# Returns non-zero when the report failed, having printed the warning AND the
# single-line recovery command carrying the tag's sha (and its provenance, so
# the recovery records the same release, not a poorer one). Whether that is
# fatal is the CALLER's call, and CR-CRU-130 §S2 gave that call ONE exception
# which is named HERE, beside the status that raises it, so the two halves of
# the rule cannot be read apart:
#   - an ORDINARY report failure is not fatal after publication (report_release
#     swallows it), while the backfill counts it into its tally;
#   - EXIT_UNDATED is the exception: report_release converts it to EXIT_ERROR.
#     The tolerance exists so a REPORTING failure cannot unpublish a release;
#     it does not exist so a DEGRADED RECORD can pass for a good one. A store
#     holding NO record for this release is recoverable, while a store holding
#     an UNDATED one is not — the ship date is gone the moment nobody is told.
#
# CR-CRU-081 §S3 — the SAME single path also carries the OPT-IN repair. With
# --repair-provenance the client is told to CORRECT the record the server
# already holds for this (type, label, commit) — re-deriving `releasedAt` and
# `crs` from what this run just computed — instead of replaying it. Without
# the flag the argv is byte-identical to the pre-081 one, so the ordinary
# re-run remains CR-CRU-080 §S3's replay and cannot rewrite a release.
#
# CR-CRU-084 §S1 — and the SAME single path also carries WHAT the release
# DELIVERED: the declared package pair, needing no git answer because it is
# derived from the version this reporter was already given (AC2). Both callers
# — the live `finish` and §S4's backfill — reach it here, so there is one
# reporter and never a second mechanism. It is scoped to the RECORDING path;
# the body says why.
emit_release_milestone() {
    local version="$1" sha="$2" client agent ship_date crs packages shown=""
    local -a provenance=()

    agent="$(ceremony_agent)"
    client="$(repo_root)/clients/python-crucible.py"

    # CR-CRU-130 §S2 — A RELEASE THIS CEREMONY CANNOT DATE IS NOT REPORTED, and
    # the ceremony says so instead of posting a poorer record in silence.
    #
    # `release_ship_date` prints NOTHING and exits 0 whenever git cannot answer
    # for this sha — a shallow clone, or a tag object the local repo never
    # fetched. Until this CR the date was simply dropped from the argv and the
    # release was recorded without it, which is the class of silence §S2 exists
    # to end: the store then holds a release whose ship date nobody will ever
    # recover, and the operator is told the ceremony succeeded. The remedy is a
    # git one and it is named, so the recovery command below records the SAME
    # release rather than a poorer one.
    ship_date="$(release_ship_date "$sha")"
    if [ -z "$ship_date" ]; then
        info "FAILED: release $version is NOT recorded in Crucible — git could not date $sha"
        info "  \`git log -1 --format=%ct $sha\` answered nothing: the commit is most likely absent"
        info "  from this clone (a shallow clone, or a tag object that was never fetched)."
        info "  remedy: \`git fetch --tags --unshallow\` (or \`--depth=<n>\`) and re-run, or record it"
        info "  directly once the date is known:"
        info "  python3 $client milestone --type release --label $version --commit $sha --agent $agent --released-at <epoch-seconds>"
        return "$EXIT_UNDATED"
    fi
    provenance+=(--released-at "$ship_date")
    shown="$shown --released-at $ship_date"
    crs="$(release_crs "$version")"
    if [ -n "$crs" ]; then
        provenance+=(--crs "$crs")
        shown="$shown --crs $crs"
    fi
    # CR-CRU-084 §S1/AC1 — WHAT this release delivered, declared on the
    # RECORDING path and deliberately NOT on the repair path.
    #
    # A repair CORRECTS an already-recorded release, and the pair is a
    # DECLARATION made when the release was recorded — not something
    # re-derivable afterwards. 0.1.0 is the proof: it delivered PyPI only (its
    # npm publish failed), a historical fact `release_packages` cannot know.
    # Re-declaring the constant pair on every repair would overwrite that
    # per-release correction with a wrong one. Such corrections are made per
    # release through the client's OWN repair path, which carries `--packages`
    # for exactly that. A repair from here always carries the tag's date, so
    # the client never refuses it: it reaches the board and corrects the date,
    # and its `--crs` is only the board's cross-check, never written.
    if [ "$REPAIR_PROVENANCE" != true ]; then
        packages="$(release_packages "$version")"
        provenance+=(--packages "$packages")
        shown="$shown --packages $packages"
    fi
    if [ "$REPAIR_PROVENANCE" = true ]; then
        provenance+=(--repair-provenance)
        shown="$shown --repair-provenance"
    fi

    # The client's ENVELOPE is captured and re-printed verbatim on the same
    # channel it was written to, so nothing an operator or a machine caller
    # used to read is lost. The interactive stderr line is never intercepted.
    local status=0 answer=""
    answer="$(python3 "$client" milestone --type release --label "$version" \
        --commit "$sha" --agent "$agent" ${provenance[@]+"${provenance[@]}"})" || status=$?
    [ -z "$answer" ] || printf '%s\n' "$answer"
    case "$status" in
        "$EXIT_SUCCESS")
            return "$EXIT_SUCCESS"
            ;;
        # CR-CRU-086 §S2 — a refusal is not a failed report: the client has
        # already named the release and the reason on the interactive channel,
        # and a "recover with" line would invite the caller to re-run the very
        # write that was refused. Passed through for the caller to tally.
        #
        # CR-CRU-129 §S4 — nothing is accumulated here. The ids a refusal
        # declined to drop are a SUBSET of what `release_named_crs` reads
        # straight off the stored records, and reading them here would make the
        # unplaceable partition depend on whether this run happened to be
        # refused — which on the `finish` path it never is.
        "$EXIT_REFUSED")
            return "$EXIT_REFUSED"
            ;;
    esac

    info "WARN: release $version is NOT recorded in Crucible; the release itself is published and complete"
    info "  recover with: python3 $client milestone --type release --label $version --commit $sha --agent $agent$shown"
    return "$EXIT_ERROR"
}

# CR-CRU-074 §S4 — retroactively record the releases that already shipped, so
# the board is not permanently missing its own history. Enumerate the repo's
# tags (`git tag`), keep ONLY bare SemVer (X.Y.Z) — a v-prefixed or non-release
# tag is never a release — and report each as a `release` milestone through the
# SAME path §S2 built (emit_release_milestone → the repo client), with the
# commit resolved from `git rev-list -n 1 <tag>`, never a guessed value or a
# gate's intent text.
#
# CR-CRU-080 §S1/§S3 — the identity is a PREFLIGHT: a backfill with none cannot
# spend one client call per tag discovering that it has no identity, so it
# refuses before the first. Idempotent through the SERVER's dedup on
# (type, label, commit), so a re-run converges on the rows already held rather
# than duplicating each release. Every tag gets a named result, and the run ends
# with an `N/M recorded` tally naming whatever did not land — a partial failure
# has to be readable in the exit summary, not only mid-log. Reporting stays
# warns-not-fails, so the exit is 0 even with a failed tag or no SemVer tags.
cmd_backfill_releases() {
    local tags tag sha status total=0 recorded=0
    local -a failed=() refused=()

    guard_agent_identity

    tags="$(git tag)"
    for tag in $tags; do
        if ! printf '%s' "$tag" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
            continue
        fi
        total=$((total + 1))
        if ! sha="$(git rev-list -n 1 "$tag" 2>/dev/null)" || [ -z "$sha" ]; then
            info "  $tag: NOT backfilled — could not resolve the tag's commit"
            failed+=("$tag")
            continue
        fi
        status=0
        emit_release_milestone "$tag" "$sha" || status=$?
        if [ "$status" -eq "$EXIT_SUCCESS" ]; then
            info "  $tag: recorded ($sha)"
            recorded=$((recorded + 1))
        elif [ "$status" -eq "$EXIT_REFUSED" ]; then
            # CR-CRU-086 §S2 — REFUSED, not recorded and not failed: the
            # report wrote nothing and the client said why. Named here too, so
            # the tally below is never read as "recorded".
            #
            # The refusal that lands here is a repair's: the board found no
            # recorded release of this tag with its commit. The board never
            # refuses a replay over its crs, which it only cross-checks, and
            # the client never refuses a repair from here, which always
            # carries the tag's date.
            info "  $tag: REFUSED — nothing was written (reason above)"
            refused+=("$tag")
        else
            failed+=("$tag")
        fi
    done

    # CR-CRU-081 §S2 — the provenance gap, once per ceremony run: whatever
    # ancestry could not place is named here rather than left invisible.
    report_unplaceable_crs

    local tally="backfill-releases: $recorded/$total recorded"
    if [ "${#refused[@]}" -gt 0 ]; then
        tally="$tally; REFUSED (nothing written): ${refused[*]}"
    fi
    if [ "${#failed[@]}" -eq 0 ]; then
        info "$tally"
    else
        info "$tally; NOT recorded: ${failed[*]}"
    fi

    return "$EXIT_SUCCESS"
}

# The release gate's newest run for the release must have passed on HEAD
# before a release branch is finished. The result is read through the repo's
# own client (release-gate --status --format json, one JSON object); a client
# that fails, answers nothing readable or cannot reach the board refuses the
# finish too: the guard fails closed. A refusal writes nothing, under --dry-run
# too.
guard_release_gate() {
    local want="$1"
    local client fix head answer="" status=0 verdict
    client="$(repo_root)/clients/python-crucible.py"
    fix="run the release gate on this commit first: scripts/release.sh gate $want"
    head="$(git rev-parse HEAD)"

    if [ ! -f "$client" ]; then
        error "cannot read the release gate for $want: the client $client is missing — $fix" "$EXIT_ERROR"
    fi
    answer="$(python3 "$client" release-gate --release "$want" --status --format json)" || status=$?

    verdict="$(python3 - "$head" "$status" "$answer" <<'PY' 2>/dev/null
import json
import sys

head, status, text = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    record = json.loads(text)
except ValueError:
    record = None
if not isinstance(record, dict):
    if status != "0":
        print("refuse the client exited " + status + " with no readable answer")
    else:
        print("refuse the client's answer is not a JSON object")
elif record.get("ok") is not True:
    print("refuse the board gave no gate result: " + str(record.get("error") or "ok is not true"))
elif record.get("outcome") == "stopped":
    print("refuse the newest gate run stopped at " + str(record.get("stoppedAt") or "an unnamed stage"))
elif record.get("outcome") != "passed":
    print("refuse the newest gate run is " + str(record.get("outcome")) + ", not passed")
elif status != "0":
    print("refuse the client exited " + status)
elif not isinstance(record.get("head"), str) or not record.get("head"):
    # A record filed before gate records carried a head.
    print("refuse the newest gate run passed but recorded no commit, so it cannot be matched to HEAD " + head[:7])
elif record.get("head") != head:
    print("refuse the newest gate run passed on " + str(record.get("head"))[:7] + ", not on HEAD " + head[:7])
else:
    print("pass")
PY
)" || verdict=""

    case "$verdict" in
        pass) return 0 ;;
        "refuse "*) error "release $want has no passed release gate on HEAD — ${verdict#refuse } — $fix" "$EXIT_ERROR" ;;
        *) error "cannot read the release gate for $want — $fix" "$EXIT_ERROR" ;;
    esac
}

# Run the release gate on the release branch through the repo's bun client,
# under the ceremony identity. The client's answer and exit code are the
# driver's own.
cmd_gate() {
    local branch
    branch="$(current_branch)"
    case "$branch" in
        release/*) ;;
        *) error "gate runs only on a release/* branch (current: $branch)" "$EXIT_USAGE" ;;
    esac
    if [ -z "$VERSION" ]; then
        error "gate requires a version: release.sh gate <X.Y.Z>" "$EXIT_USAGE"
    fi
    if [ -z "$(ceremony_agent)" ]; then
        error "no Crucible identity for the release gate — pass --agent <agentId> or set \$CRUCIBLE_AGENT. There is no fallback and no default." "$EXIT_ERROR"
    fi

    local agent client
    agent="$(ceremony_agent)"
    client="$(repo_root)/clients/bun-crucible.py"

    if [ "$DRY_RUN" = true ]; then
        echo "python3 $client release-gate --release $VERSION --agent $agent"
        return "$EXIT_SUCCESS"
    fi

    local status=0
    python3 "$client" release-gate --release "$VERSION" --agent "$agent" || status=$?
    return "$status"
}

cmd_finish() {
    local branch
    branch="$(require_release_branch)"

    if [ -z "$VERSION" ]; then
        error "finish requires a version: release.sh finish <X.Y.Z>" "$EXIT_USAGE"
    fi

    # CR-CRU-080 §S2/AC2 — the identity guard runs FIRST, before the manifest
    # is even aligned: a ceremony that cannot report must refuse to start, so
    # the operator learns while the tag does not yet exist. Everything after
    # this point either publishes or is a local, revertible commit.
    guard_agent_identity

    # The notes guard runs next, still before anything is written: a release
    # whose notes are not committed and dated is refused while it costs nothing.
    guard_release_notes "$VERSION"

    # The release gate is read next, before the package.json commit: a release
    # branch is finished only on a HEAD its newest gate run passed on. A hotfix
    # runs no release gate, so it has none to read.
    if [ "$(branch_kind "$branch")" = "release" ]; then
        guard_release_gate "$VERSION"
    fi

    # CR-CRU-061 §S7 — align the manifest to the finish version OURSELVES, so a
    # release is ONE command. This write + commit is REAL even under --dry-run:
    # it must land on the release branch BEFORE the git-flow finish or it would
    # not be on the merge, and it is a purely local commit (only the terminal
    # `git flow ... finish` / `git push` are --dry-run-gated). Idempotent — an
    # already-aligned manifest yields no diff and no commit.
    align_manifest_version "$VERSION"

    # Preflight guards next — before anything is printed or executed, and
    # regardless of --dry-run. The manifest guard now fires only when the
    # manifest could not be aligned at all.
    guard_manifest_version "$VERSION"
    release_checks "$VERSION"

    local kind
    kind="$(branch_kind "$branch")"

    # Pass -m so git-flow does not open the annotated-tag editor (which
    # GIT_MERGE_AUTOEDIT does not suppress) — otherwise finish hangs
    # non-interactively.
    local flow_cmd="git flow $kind finish -m \"Release $VERSION\" $VERSION"
    local push_cmd="git push origin master develop --tags"

    if [ "$DRY_RUN" = true ]; then
        echo "$flow_cmd"
        echo "$push_cmd"
        return "$EXIT_SUCCESS"
    fi

    debug "finishing: $flow_cmd"
    GIT_MERGE_AUTOEDIT=no git flow "$kind" finish -m "Release $VERSION" "$VERSION"
    debug "pushing: $push_cmd"
    git push origin master develop --tags

    # CR-CRU-074 §S2 — the tag is now published; record the release.
    report_release
}

# Cut the release branch, then record the release's start on the board, so a
# release cut by this driver reads as started with no separate call. The
# identity is a preflight, refused before the branch is cut. A git flow failure
# records nothing; a refused record leaves the branch and exits non-zero.
cmd_start() {
    if [ -z "$VERSION" ]; then
        error "start requires a version: release.sh start <X.Y.Z>" "$EXIT_USAGE"
    fi
    guard_agent_identity

    local agent client
    agent="$(ceremony_agent)"
    client="$(repo_root)/clients/python-crucible.py"

    if [ "$DRY_RUN" = true ]; then
        echo "git flow release start $VERSION"
        echo "python3 $client release-start --label $VERSION --commit <the new branch's HEAD> --agent $agent"
        return "$EXIT_SUCCESS"
    fi

    debug "cutting: git flow release start $VERSION"
    if ! git flow release start "$VERSION"; then
        error "git flow release start $VERSION failed — no branch was cut, and nothing was recorded in Crucible" "$EXIT_ERROR"
    fi

    local sha branch
    sha="$(git rev-parse HEAD)"
    branch="$(current_branch)"

    local status=0 answer=""
    answer="$(python3 "$client" release-start --label "$VERSION" --commit "$sha" \
        --agent "$agent")" || status=$?
    [ -z "$answer" ] || printf '%s\n' "$answer"
    if [ "$status" -ne "$EXIT_SUCCESS" ]; then
        info "FAILED: release $VERSION's start is NOT recorded in Crucible (the refusal is above); the branch $branch stays"
        case "$answer" in
            *"is not proposed"*)
                info "  recover with: python3 $client release-propose --label $VERSION --target <YYYY-MM-DD> --agent $agent"
                info "  then: python3 $client release-start --label $VERSION --commit $sha --agent $agent"
                ;;
            *)
                info "  recover with: python3 $client release-start --label $VERSION --commit $sha --agent $agent"
                ;;
        esac
        return "$EXIT_ERROR"
    fi
    info "started: $branch at $sha, recorded in Crucible"
    return "$EXIT_SUCCESS"
}

cmd_status() {
    local branch version
    branch="$(current_branch)"

    # Derive version from the latest tag; tolerate no-tag gracefully.
    if ! version="$(git describe --tags 2>/dev/null)"; then
        version="(no tag)"
    fi

    echo "branch:  $branch"
    echo "version: $version"
}

# ============================================================================
# Argument parsing
# ============================================================================

POSITIONAL=()
while [ $# -gt 0 ]; do
    case "$1" in
        -h|--help)
            usage
            exit "$EXIT_SUCCESS"
            ;;
        # CR-CRU-080 §S1 — the explicit identity source; wins over
        # $CRUCIBLE_AGENT (see ceremony_agent).
        --agent)
            if [ $# -lt 2 ] || [ -z "$2" ]; then
                echo "ERROR: --agent requires an agentId" >&2
                exit "$EXIT_USAGE"
            fi
            AGENT="$2"
            shift 2
            ;;
        --agent=*)
            AGENT="${1#--agent=}"
            if [ -z "$AGENT" ]; then
                echo "ERROR: --agent requires an agentId" >&2
                exit "$EXIT_USAGE"
            fi
            shift
            ;;
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        --verbose)
            VERBOSE=true
            shift
            ;;
        # CR-CRU-081 §S3 — the opt-in correction switch (see
        # emit_release_milestone); absent, every re-post stays the replay.
        --repair-provenance)
            REPAIR_PROVENANCE=true
            shift
            ;;
        -*)
            echo "ERROR: unknown flag: $1" >&2
            exit "$EXIT_USAGE"
            ;;
        *)
            POSITIONAL+=("$1")
            shift
            ;;
    esac
done

# First positional = subcommand, second = version (for start / set-version / finish)
if [ "${#POSITIONAL[@]}" -ge 1 ]; then
    SUBCOMMAND="${POSITIONAL[0]}"
fi
if [ "${#POSITIONAL[@]}" -ge 2 ]; then
    VERSION="${POSITIONAL[1]}"
fi

if [ -z "$SUBCOMMAND" ]; then
    usage >&2
    echo "ERROR: no subcommand given" >&2
    exit "$EXIT_USAGE"
fi

# ============================================================================
# Dispatch
# ============================================================================

case "$SUBCOMMAND" in
    start)
        cmd_start
        ;;
    set-version)
        cmd_set_version
        ;;
    checkpoint)
        cmd_checkpoint
        ;;
    finish)
        cmd_finish
        ;;
    gate)
        cmd_gate
        ;;
    check)
        cmd_check
        ;;
    status)
        cmd_status
        ;;
    backfill-releases)
        cmd_backfill_releases
        ;;
    *)
        echo "ERROR: unknown subcommand: $SUBCOMMAND" >&2
        exit "$EXIT_USAGE"
        ;;
esac
