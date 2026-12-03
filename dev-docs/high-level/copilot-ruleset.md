# The "Copilot" repository ruleset and Renovate rebasing

Two settings decide whether Renovate PRs keep moving in this repository: the
target of the repository ruleset named **Copilot**, and when Renovate rebases
its branches (`rebaseWhen`). This page records why each is set the way it is.

## The ruleset must target the default branch only

The ruleset requests a Copilot code review on pull requests into the default
branch. It is managed by hand under Settings → Rules → Rulesets.

Besides the Copilot review rule, it carries "Restrict deletions" and "Block
force pushes". From its creation on 2026-09-10 until 2026-11-27 it targeted
**all branches** with no bypass actors, so those two rules also applied to
`renovate/*`:

- Renovate rebases a branch by force-pushing it. Every such push was rejected,
  so conflicted Renovate PRs stayed conflicted.
- Merged `renovate/*` branches were not deleted, although the repository has
  "delete branch on merge" enabled and Renovate attempts the deletion itself.
  Renovate then reused the stale branch for the next update, producing PRs
  whose title named a version the branch did not contain (#1120, #1124, #1126).
- The rejection itself was reported nowhere on the pull request or on the
  Dependency Dashboard. A rebase requested through the checkbox in the PR body
  was attempted, rejected, and the checkbox unticked again.

With the default-branch target, this ruleset applies to `master` only. `master`
and the release branches stay protected against force pushes and deletions by
organization rulesets.

### Intended definition

```json
{
  "name": "Copilot",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": {
    "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "copilot_code_review",
      "parameters": { "review_on_push": true, "review_draft_pull_requests": true }
    }
  ]
}
```

Nothing checks this snippet against GitHub. To see the live definition
(`bypass_actors` is only returned to tokens that can edit the ruleset):

```bash
gh api "repos/elastic/terraform-provider-ec/rulesets?includes_parents=false" \
  --jq '.[] | select(.name == "Copilot") | .id' \
  | xargs -I{} gh api repos/elastic/terraform-provider-ec/rulesets/{} \
      --jq '{name, target, enforcement, bypass_actors, conditions, rules}'
```

### How to tell that Renovate is being rejected

Rejected pushes and deletions are listed by the rule-suites API and under
Settings → Rules → Insights:

```bash
gh api --paginate "repos/elastic/terraform-provider-ec/rulesets/rule-suites?rule_suite_result=fail&time_period=day&per_page=100" \
  --jq '.[] | select(.ref | startswith("refs/heads/renovate/")) | [.pushed_at, .ref, .actor_name] | @tsv' | sort -u
```

The query covers the last 24 hours and only `renovate/*` branches; Renovate's
automerge attempts on `master` also show up as failed rule suites while a
required check is pending, and those are expected. Any line newer than the last
change to the rulesets means a ruleset is blocking Renovate again.

## Do not push to `renovate/*` branches by hand

Renovate stops updating a branch once it contains a commit from an author it
does not recognise, including a "Merge branch 'master'" commit made to bring
the branch up to date. The Dependency Dashboard lists such PRs under "PR Edited
(Blocked)". While branch deletion was blocked, these frozen branches also
outlived their PRs and were reused for later updates.

To hand a branch back to Renovate, tick the rebase checkbox in the PR body or
the PR's checkbox under "PR Edited (Blocked)" on the Dependency Dashboard;
Renovate then rebuilds the branch and discards the manual commits.

Closing the PR is not a way to unblock it. Renovate takes a closed PR as a
decision to ignore the update named in its title and does not open it again,
even after the branch is deleted, until someone ticks the update's checkbox on
the Dependency Dashboard. A title with a full version (`to v1.9.1`) stops
matching at the next release; a major-only title (`to v7`) covers every later
release of that major. A PR titled with a group name is the exception: Renovate
opens it again on its next run.

Commits pushed by `renovate-notice.yml` (NOTICE and serverless client
regeneration) do not freeze a branch: their author is listed in
`gitIgnoredAuthors` in `renovate.json`.

## Renovate rebasing (`rebaseWhen`)

`renovate.json` does not set `rebaseWhen`. Elastic's shared Renovate preset
sets `rebaseWhen: conflicted`, so Renovate rebases a PR only when it conflicts
with `master`. A PR does not have to be up to date to merge, because PRs merge
through a merge queue; see [`merge-queue.md`](./merge-queue.md). Rebasing only
on conflict also means nothing retries a failed acceptance run on a Renovate
branch: comment `buildkite test this` on the PR or tick its rebase checkbox.

From 2026-11-30 until shortly after the merge queue came into use on
2026-12-02, `renovate.json` set:

- `rebaseWhen: behind-base-branch` at the top level, for PRs Renovate
  automerges. `master` required branches to be up to date before merging, so a
  Renovate PR that was approved and green but behind `master` could only merge
  after Renovate rebased it, and under `conflicted` that rebase never happened.
- `rebaseWhen: conflicted` for major updates and the "serverless client
  generators" group. Those wait for a human review, and rebasing them on every
  change to `master` would only have started acceptance runs nobody was waiting
  for.

The values were explicit because `auto` resolves to `behind-base-branch` for
every PR in a repository that requires up-to-date branches. Set them again if
the merge queue is ever turned off and the up-to-date rule comes back.

### Cost of `behind-base-branch`

Each rebase starts one full run of the paid Buildkite acceptance pipeline. A PR
that changes `go.mod` or `go.sum` gets two pushes per rebase, Renovate's and
then the one from `renovate-notice.yml`; the pipeline's "cancel running branch
builds" setting cancels the run for the first. Under `behind-base-branch`:

- every commit to `master` rebases every open automerge Renovate PR on
  Renovate's next run, including one whose checks are failing, until that PR
  merges or is closed;
- several green PRs land one at a time, each landing rebasing the rest.

If `rebaseWhen: behind-base-branch` is ever set again, fix or close a Renovate
PR whose acceptance run keeps failing instead of leaving it open; a closed PR
with a group title comes back on Renovate's next run.
