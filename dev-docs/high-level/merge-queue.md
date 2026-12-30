# Merge queue on `master`

Pull requests merge into `master` through a GitHub merge queue, in use since 2026-12-02. This
page describes what runs for a queue entry, the settings behind the queue, and how to undo it.

## Why

Before the queue, `master` required a pull request branch to be up to date before it merged, and
GitHub does not bring a branch up to date by itself. A pull request that was approved and green
but behind `master` needed someone to merge `master` into it and wait for another paid acceptance
run. The queue replaces the up-to-date rule: GitHub builds the commit that would land on `master`,
runs the required checks on it, and merges it when they pass.

To merge a pull request, use "Merge when ready". GitHub adds it to the queue once it is approved
and its required checks are green on its own head commit. Renovate adds its automerged pull
requests to the queue itself.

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
[reproducer-factory](./reproducer-factory.md) or
[code-factory](./agentic-workflows.md#acceptance-tests-on-factory-pull-requests) pull request can
only enter the queue once its required checks are green on its own head, which takes a build a
maintainer asked for with `buildkite test this`.

The push to `master` that follows a queue merge starts no second acceptance build.
`skip_builds_for_existing_commits` in `catalog-info.yaml` is there to skip it, because the queue
build has already passed on that same commit. A commit that reaches `master` any other way is new
to the pipeline and is built. For a text-only entry this should mean that nothing paid runs on
that commit at all: the queue build reports green without running the suite and the push is
skipped (not seen yet, see "Not verified"). The provider code is then the same as on the previous
`master` commit, and the next full run on `master` is the daily scheduled build, which is set up
in the Buildkite UI and is not part of `catalog-info.yaml`.

With `skip_builds_for_existing_commits` on, the daily scheduled build still runs on a commit that
already has a build. So do a build the PR bot starts for `buildkite test this` and "Rebuild" in
the Buildkite UI, on a commit whose earlier build had failed. If a commit is left with a failed
build and no new one starts, use "Rebuild", or `buildkite test this` when the commit is the head
of a pull request.

A pull request therefore gets at least one acceptance run for each push to its branch and one
more in the queue. A failed or timed-out queue run removes the pull request from the queue, and
every entry behind it is rebuilt; add the pull request again to retry. Nobody is told when this
happens to an automerged Renovate pull request, so look at open Renovate pull requests when a
queue run fails.

Nothing retries a failed acceptance run on a Renovate branch either. Renovate rebases a branch
only when it conflicts with `master`, so a Renovate pull request whose run failed stays red, and
out of the queue, until someone comments `buildkite test this` on it or ticks its rebase checkbox.

## Settings

The queue is set in the branch protection for `master`, on the repository's settings page.
GitHub's API cannot switch a merge queue on or off in a branch protection.

- "Require merge queue" is on, with:
  - merge method **Squash**;
  - build concurrency **1**, so that the queue runs at most one paid suite at a time. The setting
    limits queue builds only: pull request and scheduled acceptance builds can still run alongside
    a queue build;
  - minimum group size 1, maximum 5;
  - "Only merge non-failing pull requests" on (a ruleset calls the same option "Require all queue
    entries to pass required checks");
  - status check timeout 90 minutes; an acceptance run takes about 25 to 35 minutes once it starts.
- "Require branches to be up to date before merging" is off in the branch protection for `master`,
  and the same option is off in the "Require Workflows Gate" ruleset. With the queue on, the rule
  would only force the reruns the queue is there to remove.
- [`renovate.json`](../../renovate.json) does not set `rebaseWhen`, so the `rebaseWhen: conflicted`
  of Elastic's shared Renovate preset applies: Renovate rebases a pull request only when it
  conflicts. See [`copilot-ruleset.md`](./copilot-ruleset.md).

To undo, turn the two up-to-date options back on first and then "Require merge queue" off. Then
restore the three `rebaseWhen` values in `renovate.json` that
[`copilot-ruleset.md`](./copilot-ruleset.md) describes (#1136 added them), or automerged Renovate
pull requests that fall behind `master` stop merging. Update this page, that one,
[`testing.md`](./testing.md) and [`README.md`](./README.md) in the same pull request. The
workflow triggers and pipeline settings are harmless without a queue: no `merge_group` event is
sent.

## Checked so far

Observed between 2026-12-01 and 2026-12-03; the pipeline settings in `catalog-info.yaml` were
merged on 2026-11-30, two days before the queue was switched on. The first three pull requests
that merged through the queue showed that:

- all five required checks report on the queue commit, including `Workflows Gate`, which is
  required by a ruleset and not by the branch protection;
- `master` moves to the commit the queue built, and the push starts no acceptance build;
- Elastic's PR bot starts no acceptance build when a pull request is added to or removed from the
  queue;
- Renovate adds its automerged pull requests to the queue without a person.

With `skip_builds_for_existing_commits` on:

- the daily scheduled build of `master` ran on three days, each time on a commit that already had
  a build;
- `buildkite test this` on a commit whose build had failed started a new build;
- "Rebuild" in the Buildkite UI on a commit whose build had failed started a new build.

## Not verified

- Whether Renovate adds a pull request to the queue again after a failed queue run when it has no
  reason to rebase it. The one case seen so far was added again one second after Renovate rebased
  it, under `rebaseWhen: behind-base-branch`, which is no longer set. Without a rebase it may need
  a person: use "Merge when ready" on it again.
- Whether the PR bot and "Rebuild" also start a build on a commit whose earlier build passed, was
  cancelled or is still running.
- Whether a queue build of a text-only entry skips the suite. No such entry has been queued yet.
  `docs_only_change` relies on `BUILDKITE_MERGE_QUEUE_BASE_BRANCH` being the base and
  `BUILDKITE_BRANCH` the temporary branch; a merge queue build of another Elastic pipeline sets
  them that way (`main` and `gh-readonly-queue/main/pr-<N>-<sha>`, with
  `BUILDKITE_PULL_REQUEST=false`). If either differs, the build runs the full suite.
- Whether a failed, cancelled or still-running build counts as an existing build for a push. On
  another Elastic pipeline with the setting on, a branch build and a pull request build of the
  same commit both ran when they started within seconds of each other, so the setting does not
  remove the double build listed under "Not changed".

## Not changed

- The push to `master` after a merge still starts the three workflows above, although the queue
  has just run them on the same commit. They are free.
- A pull request commit can still get two acceptance builds, one from Buildkite's webhook and one
  from the PR bot.
- When an entry is removed from the queue, Buildkite cancels its build mid-run. The `pre-exit`
  sweep only deletes deployments and projects older than three hours, so what that build created
  is cleaned up by a later build.
