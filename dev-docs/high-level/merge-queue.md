# Merge queue on `master`

The repository is prepared for a GitHub merge queue on `master`. **The queue is not switched on
yet**; this page describes what the repository does once it is, and the settings that still have
to be changed by hand.

## Why

`master` requires a pull request branch to be up to date before it merges, and GitHub does not
bring a branch up to date by itself. A pull request that is approved and green but behind `master`
therefore needs someone to merge `master` into it and wait for another paid acceptance run. The
exception is the pull requests Renovate automerges: Renovate rebases them when they fall behind,
because [`renovate.json`](../../renovate.json) sets `rebaseWhen: behind-base-branch`, and each of
those rebases is another paid run (see [`copilot-ruleset.md`](./copilot-ruleset.md)). A merge
queue replaces the up-to-date rule: GitHub builds the commit that would land on `master`, runs the
required checks on it, and merges it when they pass.

## What runs for a queue entry

GitHub creates a temporary branch `gh-readonly-queue/master/pr-<N>-<sha>` for each entry and waits
for every required check on its head commit:

| Required check | Where it comes from |
|---|---|
| `Unit` | [`go.yml`](../../.github/workflows/go.yml), on `merge_group` |
| `Validate OpenSpecs` | [`openspec.yml`](../../.github/workflows/openspec.yml), on `merge_group` |
| `Workflows Gate` | [`workflows.yml`](../../.github/workflows/workflows.yml), on `merge_group`; the workflow tests always run for a queue entry |
| `buildkite/terraform-provider-ec-acceptance` | the acceptance pipeline, through `build_merge_group_checks_requested` in [`catalog-info.yaml`](../../catalog-info.yaml) |
| `CLA` | the CLA checker; nothing in this repository |

The acceptance build of a queue entry runs the **full suite**, with one exception: when everything
between `master` and the entry is text only (`docs/`, `dev-docs/`, `openspec/`, `.changelog/`), the
build reports green without running anything paid. The comparison is against `master`, not against
the entry ahead in the queue, so a text-only entry queued behind a code change runs the suite. An
entry whose base has gained a commit it does not contain runs the suite too. The rule is
`docs_only_change` in
[`.buildkite/acceptance-test-selection.sh`](../../.buildkite/acceptance-test-selection.sh).

A queue build is never narrowed to one test and never refused. A
[reproducer-factory](./reproducer-factory.md) pull request can only enter the queue once its
required checks are green on its own head, which takes a build a maintainer asked for with
`buildkite test this`.

The push to `master` that follows a queue merge should not start another acceptance build:
`skip_builds_for_existing_commits` in `catalog-info.yaml` is there to skip it, because the queue
build has already passed on that same commit. A commit that reaches `master` any other way is new
to the pipeline and is built. For a text-only entry this means nothing paid runs on that commit at
all: the queue build reports green without running the suite and the push is skipped, where today
the push to `master` runs the full suite. The provider code is then the same as on the previous
`master` commit, and the next full run on `master` is the daily scheduled build, which is set up
in the Buildkite UI and is not part of `catalog-info.yaml`.

Exactly which builds the setting suppresses is not verified (see below). If a commit is left with
a failed or cancelled build and no new one starts, use "Rebuild" on that build in the Buildkite
UI; that works with the setting on.

A pull request therefore gets at least one acceptance run for each push to its branch and one more in the
queue. A failed or timed-out queue run removes the pull request from the queue, and every entry
behind it is rebuilt; add the pull request again to retry. Nobody is told when this happens to an
automerged Renovate pull request, so look at open Renovate pull requests when a queue run fails.

## Switching it on

Do these in order; they need repository admin access. Until step 1 is merged, a queue on `master`
would wait for `Validate OpenSpecs` and `Workflows Gate`, which would never report on a queued
commit, and block every merge.

1. Merge the change that adds this page, and confirm the acceptance pipeline's GitHub settings show
   "Build merge queues", "Cancel builds for destroyed merge groups" and "Skip builds with existing
   commits" enabled and that the pipeline's webhook on the repository lists the `merge_group`
   event. Then check two things that "Skip builds with existing commits" must not break. If either
   fails, remove `skip_builds_for_existing_commits` from `catalog-info.yaml` with a pull request.
   Steps 2 to 5 do not have to wait for the second check:
   - comment `buildkite test this` on a pull request whose head commit already has a build, and
     confirm a new build starts. This is the only way a
     [reproducer-factory](./reproducer-factory.md) pull request, whose first build is always
     refused, turns green, and the way to retry a flaky run;
   - on the following day, confirm the daily scheduled build of `master` still ran. The commit
     it builds always has a build already, the one from the push.
2. In the branch protection for `master`, enable "Require merge queue" with:
   - merge method **Squash**;
   - build concurrency **1**, so that the queue runs at most one paid suite at a time. The setting
     limits queue builds only: pull request and scheduled acceptance builds can still run alongside
     a queue build;
   - minimum group size 1;
   - "Only merge non-failing pull requests" on (a ruleset calls the same option "Require all queue
     entries to pass required checks");
   - status check timeout 90 minutes; an acceptance run takes about 25 to 35 minutes once it starts.
3. Turn off "Require branches to be up to date before merging" in the branch protection for
   `master`, and the same option in the "Require Workflows Gate" ruleset. With the queue on, the
   rule only forces the reruns the queue is there to remove.
4. Queue one pull request and check that all five required checks report on the
   `gh-readonly-queue/master/…` commit, that the pull request merges, and that the push to
   `master` starts no second acceptance build. A second build is only wasted money, not a reason
   to undo the queue.
5. Once the queue has merged pull requests without the up-to-date rule, remove the top-level
   `rebaseWhen` from [`renovate.json`](../../renovate.json) with a pull request (see "Not changed").

To undo, turn the two up-to-date options back on first and then "Require merge queue" off. The
workflow triggers and pipeline settings are harmless without a queue: no `merge_group` event is
sent. If step 5 is already done, restore the top-level `rebaseWhen: behind-base-branch` in
`renovate.json` as well, or automerged Renovate pull requests that fall behind `master` stop
merging.

## Not verified before the first queued pull request

- Whether GitHub lets a pull request that is behind `master` into the queue between steps 2 and 3,
  while both up-to-date options are still on.
- Whether a queue set up in the branch protection waits for `Workflows Gate`, which is required
  by a ruleset and not by the branch protection.
- Whether Elastic's PR bot starts another acceptance build when a pull request is added to or
  removed from the queue.
- Whether merging the `catalog-info.yaml` change adds the `merge_group` event to the existing
  webhook (step 1 checks this).
- Whether "Skip builds with existing commits" skips the push to `master` after a queue merge
  (step 4 checks this). Buildkite's merge queue guide names the setting as a way to avoid that
  build.
- Whether it also skips the daily scheduled build of `master` (step 1 checks this). Buildkite
  documents the setting among the GitHub trigger settings and does not mention schedules; no other Elastic pipeline uses the
  setting together with a schedule.
- Whether the same setting skips a build the PR bot starts for `buildkite test this` on a commit
  that already has a build (step 1 checks this). If it did, a reproducer-factory pull request
  would keep its refused build and could never pass.
- Whether a failed, cancelled or still-running build counts as an existing build. On another
  Elastic pipeline with the setting on, a branch build and a pull request build of the same commit
  both ran when they started within seconds of each other, so the setting does not remove the
  double build listed under "Not changed".
- Whether a Renovate pull request removed from the queue after a failed run is added again without
  a person. Renovate does add its pull requests to a queue: the Elastic Stack provider's repository
  shows it with the same bot.
- Whether a merge queue build of this pipeline sets `BUILDKITE_MERGE_QUEUE_BASE_BRANCH` to the
  base and `BUILDKITE_BRANCH` to the temporary branch, which `docs_only_change` relies on. A merge
  queue build of another Elastic pipeline does (`main` and `gh-readonly-queue/main/pr-<N>-<sha>`,
  with `BUILDKITE_PULL_REQUEST=false`). If either differs, the build runs the full suite.

## Not changed

- The push to `master` after a merge still starts the three workflows above, although the queue
  has just run them on the same commit. They are free.
- Until the queue is on, every merge is a new squash commit and still gets its acceptance build on
  `master`.
- A pull request commit can still get two acceptance builds, one from Buildkite's webhook and one
  from the PR bot.
- When an entry is removed from the queue, Buildkite cancels its build mid-run. The `pre-exit`
  sweep only deletes deployments and projects older than three hours, so what that build created
  is cleaned up by a later build.
- [`renovate.json`](../../renovate.json) is untouched and still sets
  `rebaseWhen: behind-base-branch`. With a queue, Renovate needs to rebase a pull request only when
  it conflicts. Step 5 removes the top-level setting, so that the `rebaseWhen: conflicted` of
  Elastic's shared Renovate preset applies again; the two `rebaseWhen: conflicted` overrides in
  `renovate.json` are then redundant. [`copilot-ruleset.md`](./copilot-ruleset.md) describes the
  setting and says that the queue is not enabled; update it in the same pull request.
