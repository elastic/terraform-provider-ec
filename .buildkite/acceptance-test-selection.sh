#!/bin/bash
# Sourced by .buildkite/acceptance.sh. Decides whether a build runs the whole acceptance suite, one
# named test, nothing because the change is text only (docs_only_change), or nothing because nobody
# asked for the run on a factory branch (reproducer_factory_build_refused,
# code_factory_build_refused). Kept apart from acceptance.sh so the decisions can be tested without
# running anything paid: see .github/scripts/workflows/lib/buildkite-acceptance-test-selection.test.mjs.
#
# This pipeline gets builds from two sources, and they name the branch differently:
#   - Buildkite's own GitHub webhook builds every pull request branch of this repository on open,
#     on push and when the pull request's base branch is changed, whoever the author is.
#     BUILDKITE_SOURCE is `webhook`, BUILDKITE_BRANCH is the plain branch name, and no GITHUB_PR_*
#     variable is set.
#   - Elastic's PR bot (.buildkite/pull-requests.json) creates builds through the API for authors
#     with standing and for a maintainer's `buildkite test this` comment. BUILDKITE_SOURCE is `api`
#     (`ui` for a rebuild of such a build), BUILDKITE_BRANCH is `<owner>:<branch>` even for a branch
#     of this repository, and GITHUB_PR_BRANCH, GITHUB_PR_OWNER, GITHUB_PR_BASE_OWNER,
#     GITHUB_PR_TARGET_BRANCH and GITHUB_PR_TRIGGER_USER describe the pull request and who asked.
#     GITHUB_PR_EVENT_TYPE says why: `issue_comment` for a comment (seen on build 3475),
#     `pull_request` for an open or a push.
#
# A merge queue on master adds a third kind, once "Build merge queues" is on for the pipeline (see
# catalog-info.yaml and dev-docs/high-level/merge-queue.md):
#   - Buildkite builds each queue entry from GitHub's merge_group event. BUILDKITE_BRANCH is the
#     temporary `gh-readonly-queue/<base>/pr-<N>-<sha>` branch, BUILDKITE_COMMIT the commit that
#     would land on the base, and BUILDKITE_MERGE_QUEUE_BASE_BRANCH and
#     BUILDKITE_MERGE_QUEUE_BASE_COMMIT describe what the entry was built on. It is not a pull
#     request build. Such a build always runs the full suite, with one exception: docs_only_change.
#     Nothing is narrowed and nothing is refused, because the branch is never a factory branch. A
#     reproducer-factory or code-factory pull request can only enter the queue once its required
#     checks are green on its own head, and that takes a build a person asked for
#     (reproducer_factory_build_refused, code_factory_build_refused).
#
# The narrowing rule applies only to pull requests into ACCEPTANCE_BASE_BRANCH. docs_only_change
# works for any base, so that a text-only backport does not run the paid suite. Buildkite's webhook
# builds a pull request again when the pull request's base branch is changed
# (build_pull_request_base_branch_changed, set in the pipeline's Buildkite settings), so whether
# that build skips the suite is decided against the base the pull request now targets. On a
# reproducer-factory or code-factory branch that build is refused like a push (see below).
#
# Contract: acceptance_test_name prints a `go test -run` pattern, or prints nothing. Nothing means
# "run the full suite". Every doubt resolves to nothing, because the Buildkite context is a required
# check on master and a narrowed run that should have been a full one would let an untested change
# merge green. Each arm must therefore fail open towards the full suite, never towards a narrow one.
#
# One arm per factory branch prefix. To add one, add a case arm and a function; do not widen an
# existing arm.

ACCEPTANCE_BASE_BRANCH='master'

# True when the build is for a pull request into ACCEPTANCE_BASE_BRANCH, by every variable that
# names the base.
pull_request_into_base_branch() {
  [[ "${BUILDKITE_PULL_REQUEST:-false}" != "false" ]] || return 1
  [[ "${BUILDKITE_PULL_REQUEST_BASE_BRANCH:-}" == "$ACCEPTANCE_BASE_BRANCH" ]] || return 1
  [[ -z "${GITHUB_PR_TARGET_BRANCH:-}" || "$GITHUB_PR_TARGET_BRANCH" == "$ACCEPTANCE_BASE_BRANCH" ]]
}

# Prints the branch of this repository the build is for, in either naming, or nothing when the
# branch lives in a fork or cannot be told. Used to decide whether a build may be NARROWED, so every
# doubt prints nothing.
same_repository_branch() {
  if [[ -n "${GITHUB_PR_BRANCH:-}" ]]; then
    [[ -n "${GITHUB_PR_OWNER:-}" && "$GITHUB_PR_OWNER" == "${GITHUB_PR_BASE_OWNER:-}" ]] || return 0
    [[ "${BUILDKITE_BRANCH:-}" == "${GITHUB_PR_OWNER}:${GITHUB_PR_BRANCH}" ]] || return 0
    printf '%s' "$GITHUB_PR_BRANCH"
    return 0
  fi
  local branch="${BUILDKITE_BRANCH:-}"
  [[ -n "$branch" && "$branch" != *:* ]] || return 0
  printf '%s' "$branch"
}

# True when the branch the build is for starts with $1, in either naming and under any owner. Used
# only to decide whether to REFUSE, so it matches broadly.
factory_branch_has_prefix() {
  local prefix="${1:-}" buildkite_branch="${BUILDKITE_BRANCH:-}"
  [[ -n "$prefix" ]] || return 1
  [[ "${buildkite_branch##*:}" == "$prefix"* ]] && return 0
  [[ "${GITHUB_PR_BRANCH:-}" == "$prefix"* ]]
}

# True only when the PR bot created this build for a person's comment that is exactly
# `buildkite test this`. Every doubt is false.
#
# The comment must be exactly `buildkite test this`. The PR bot's own pattern
# (trigger_comment_regex in pull-requests.json) is anchored only at the start and also accepts
# "test it" and "build this", so an ordinary review comment beginning "test it with a larger
# deployment" would start a build under the reviewer's name without anyone deciding to run anything.
#
# The event must be a comment with that exact text, and the requester must be named and not a bot.
# Whether the commenter is a maintainer is NOT checked here and cannot be: the PR bot decides whose
# comments start a build, through allow_org_users and allowed_repo_permissions in
# pull-requests.json, which are part of this gate.
person_asked_for_build() {
  case "${BUILDKITE_SOURCE:-}" in api | ui) ;; *) return 1 ;; esac
  [[ "${GITHUB_PR_EVENT_TYPE:-}" == "issue_comment" ]] || return 1
  [[ "${GITHUB_PR_TRIGGER_COMMENT:-}" =~ ^[[:space:]]*buildkite[[:space:]]+test[[:space:]]+this[[:space:]]*$ ]] || return 1
  local requester="${GITHUB_PR_TRIGGER_USER:-}"
  [[ -n "$requester" && "$requester" != *"[bot]" ]]
}

# True when a build on a reproducer-factory branch must not run anything, because no person asked
# for it.
#
# A repro pull request carries Go that an agent wrote after reading an untrusted issue, and both the
# acceptance tests and the pre-exit sweep compile and run the ec/acc package with the live Elastic
# Cloud API key. Buildkite's webhook builds such a pull request the moment it opens (see the top of
# this file), so the only place left to hold the run back until a maintainer has read the test is
# here. Only a build the PR bot created for a person's comment runs: that is a maintainer commenting
# `buildkite test this` (person_asked_for_build). A push to the branch does not count, not even by a
# person with standing: clicking "Update branch" is a push, and it must not run code nobody has
# decided to run. After a push, a comment is needed again.
#
# Unlike the narrowing rule, every doubt here resolves to REFUSING: the branch is recognised by its
# prefix in either variable and under any owner (factory_branch_has_prefix), and anything short of a
# person's exact comment is refused.
reproducer_factory_build_refused() {
  factory_branch_has_prefix 'reproducer-factory/' || return 1
  if person_asked_for_build; then return 1; fi
  return 0
}

# True when a build on a code-factory branch must not run anything, because no person asked for it.
#
# A code-factory pull request carries Go that an agent wrote after reading an untrusted issue, and the
# acceptance tests and the pre-exit sweep compile and run it with the live Elastic Cloud API key.
# Same rule as reproducer_factory_build_refused: only a person's exact `buildkite test this` comment
# runs it, and every doubt refuses. The prefix must stay equal to ISSUE_BRANCH_PREFIX in
# .github/scripts/workflows/lib/intake/code-factory-constants.js without its `issue-` suffix: the
# refusal matches the wider `code-factory/` on purpose.
code_factory_build_refused() {
  factory_branch_has_prefix 'code-factory/' || return 1
  if person_asked_for_build; then return 1; fi
  return 0
}

# Fetches the base branch so the functions below can diff against it. A checkout that is already
# shallow stays shallow (--depth=50). A full clone is fetched without --depth: with it, git would cut
# the clone's history at 50 commits, and a pull request that forked earlier than that would lose its
# connection to the base, so every rule below would fall back to the full suite for it.
fetch_base() {
  local base="$1"
  if [[ "$(git rev-parse --is-shallow-repository 2>/dev/null)" == "true" ]]; then
    git fetch --depth=50 origin "$base" >&2
  else
    git fetch origin "$base" >&2
  fi
}

# True when HEAD has exactly one merge base with the base branch. With more than one (possible only
# when the base branch itself has merge commits) a three-dot diff is taken against whichever git
# lists first, and a merge on the pull request branch can then hide a change: the diff shows one
# harmless file while merging the pull request would also revert another. Both rules below read a
# three-dot diff, so both require this.
single_merge_base() {
  local base="$1" merge_bases
  merge_bases=$(git merge-base --all "origin/${base}" HEAD) || return 1
  [[ -n "$merge_bases" && "$merge_bases" != *$'\n'* ]]
}

# Prints the base branch of the merge queue entry this build is for, or nothing when the build is not
# a merge queue build or does not look like one in every respect. Buildkite sets
# BUILDKITE_MERGE_QUEUE_BASE_BRANCH only on builds it creates for a merge group; GitHub names the
# base as a ref, so a leading refs/heads/ is dropped. The branch must be the temporary one GitHub
# creates for that base: a mismatch means the variables do not describe what is checked out.
merge_queue_base_branch() {
  local base="${BUILDKITE_MERGE_QUEUE_BASE_BRANCH:-}"
  base="${base#refs/heads/}"
  [[ -n "$base" ]] || return 0
  local branch="${BUILDKITE_BRANCH:-}"
  branch="${branch#refs/heads/}"
  [[ "$branch" == "gh-readonly-queue/${base}/"* ]] || return 0
  printf '%s' "$base"
}

# True when the build is for a change that touches nothing but text that cannot change provider
# behaviour, in which case acceptance.sh reports the required check green without running the paid
# suite. Every doubt returns non-zero, which means "run the suite".
#
# Two kinds of build qualify: a pull request build, compared with the pull request's base, and a
# merge queue build, compared with the queue's base branch as it is now. The second comparison
# covers every entry ahead in the queue as well as this one, on purpose. A queue can be set up to
# merge an entry whose own build failed when a later entry's build passes, and a skipped suite on
# the later entry must not vouch for provider code in the earlier one. The price is that a text-only
# entry queued behind a code change runs the suite. The base must also still be an ancestor of the
# queue entry; a pull request is exempt from that, being normally behind its base.
#
# Rename detection is off. With it on, moving a provider file into docs/ is reported as the single
# destination path, the deletion from the provider tree goes unseen, and the suite would be skipped
# for a change that removes provider code. With --no-renames the move is listed as both paths.
docs_only_change() {
  local base queue_build=false
  base="$(merge_queue_base_branch)"
  if [[ -n "$base" ]]; then
    queue_build=true
  else
    # Not a merge queue build: only a pull request build can be skipped.
    [[ -z "${BUILDKITE_MERGE_QUEUE_BASE_BRANCH:-}" ]] || return 1
    [[ "${BUILDKITE_PULL_REQUEST:-false}" == "false" ]] && return 1
    base="${BUILDKITE_PULL_REQUEST_BASE_BRANCH:-master}"
  fi
  # Fail-safe: if we cannot see the base, run the suite rather than skip.
  fetch_base "$base" || return 1
  single_merge_base "$base" || return 1
  # A queue entry is built on top of its base. If the base has since gained a commit the entry does
  # not contain, the three-dot diff below would leave that commit out, so run the suite instead.
  if [[ "$queue_build" == true ]]; then
    git merge-base --is-ancestor "origin/${base}" HEAD || return 1
  fi
  local files
  files=$(git diff --no-renames --name-only "origin/${base}...HEAD") || return 1
  [[ -n "$files" ]] || return 1
  # Here-string: grep -q would SIGPIPE echo under pipefail and invert to a false skip.
  ! grep -qvE '^(docs/|dev-docs/|openspec/|\.changelog/)' <<< "$files"
}

# The reproducer-factory workflow opens a draft PR on reproducer-factory/issue-<N> carrying a single
# acceptance test that fails while the bug is present. Running the other ~60 tests against the live
# Elastic Cloud API for that PR buys nothing, so the build runs just that test.
#
# The prefix must stay equal to ISSUE_BRANCH_PREFIX in
# .github/scripts/workflows/lib/intake/reproducer-factory-constants.js, and the file and function
# names to the ones the prompt in .github/workflows/reproducer-factory-issue.md prescribes.
#
# Narrowing applies only while the PR is still exactly what the factory opened:
#   - the diff against the base is the addition of that one test file and nothing else. The moment
#     a fix (or any other change) lands on the branch, the full suite runs, so a fix cannot merge on
#     a one-test check. Rename detection is off: with it on, moving another file onto the test's
#     path shows up as that one path, and the deletion of the other file would go unseen;
#   - every commit on the branch, merge commits aside, was authored by the workflow's git identity.
#     This is a tripwire for a human continuing the work on the branch, not an authentication check:
#     an author name is whatever the committer says it is. The diff check above is what keeps the
#     result sound. Merge commits are left out so that a maintainer can bring the pull request up to
#     date with GitHub's "Update branch" button, whose merge commit carries their name, and still
#     get the one-test run. In exchange each merge commit must be a plain merge of the base that
#     leaves the test file alone, and the branch must have a single merge base with the base
#     branch; both are checked in the function;
#   - the file declares the test. This is only a cheap early check on the text: a build constraint,
#     a comment or a t.Skip can still leave nothing to run, and `go test -run` with a pattern that
#     matches nothing exits 0. narrowed_run_passed_test below is what catches that, on the output of
#     the run itself.
REPRODUCER_FACTORY_COMMIT_AUTHOR='github-actions[bot]'

reproducer_factory_test_name() {
  local branch="$1"
  [[ "$branch" =~ ^reproducer-factory/issue-([1-9][0-9]*)$ ]] || return 0
  local issue="${BASH_REMATCH[1]}"
  local test_file="ec/acc/issue_${issue}_acc_test.go"
  local test_name="TestAccReproduceIssue${issue}"

  pull_request_into_base_branch || return 0
  local base="$ACCEPTANCE_BASE_BRANCH"
  fetch_base "$base" || return 0

  single_merge_base "$base" || return 0

  local changes
  changes=$(git diff --no-renames --name-status "origin/${base}...HEAD") || return 0
  [[ "$changes" == "A"$'\t'"$test_file" ]] || return 0

  local authors
  authors=$(git log --no-merges --format=%an "origin/${base}..HEAD") || return 0
  [[ -n "$authors" ]] || return 0
  # Here-string, not a pipe: grep -q would SIGPIPE the writer under pipefail.
  if grep -qvxF "$REPRODUCER_FACTORY_COMMIT_AUTHOR" <<< "$authors"; then
    return 0
  fi

  # Merge commits are exempt from the author check, so each must be nothing more than the base
  # branch merged in: two parents, the second already part of the base, and the repro test left as
  # the first parent had it. Anything else (a side branch, an octopus, an edit to the test made
  # inside the merge) is a human continuing the work, and the full suite runs.
  local merges merge
  merges=$(git rev-list --merges "origin/${base}..HEAD") || return 0
  for merge in $merges; do
    [[ "$(git rev-list --no-walk --parents "$merge" | wc -w)" -eq 3 ]] || return 0
    git merge-base --is-ancestor "${merge}^2" "origin/${base}" || return 0
    git diff --quiet "${merge}^1" "$merge" -- "$test_file" || return 0
  done

  # A regular file, not a symlink: the test Go compiles must be the text checked here.
  [[ -f "$test_file" && ! -L "$test_file" ]] || return 0
  grep -qE "^func ${test_name}\(t \*testing\.T\)" "$test_file" || return 0

  printf '^%s$' "$test_name"
}

# After a narrowed run that exited 0: did the selected test really run and pass? Takes the pattern
# acceptance_test_name printed and the captured `go test -v` output. Returns non-zero when there is
# no `--- PASS` line for the test or there is a `--- SKIP` line for it, which is what a skipped
# test, a file excluded by a build constraint, or a declaration that only exists inside a comment or
# a string looks like. Without this, such a run would paint the required check green having tested
# nothing.
narrowed_run_passed_test() {
  local pattern="$1" log="$2"
  local test_name="${pattern#^}"
  test_name="${test_name%\$}"
  [[ "$test_name" =~ ^[A-Za-z0-9_]+$ ]] || return 1
  if grep -qE "^--- SKIP: ${test_name} \(" "$log"; then
    return 1
  fi
  grep -qE "^--- PASS: ${test_name} \(" "$log"
}

acceptance_test_name() {
  local branch
  branch="$(same_repository_branch)"
  case "$branch" in
    reproducer-factory/issue-*) reproducer_factory_test_name "$branch" ;;
    *) ;;
  esac
  return 0
}
