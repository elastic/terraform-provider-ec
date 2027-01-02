# Agentic workflows

This repository runs GitHub Agentic Workflows (gh-aw) that act on issues and pull requests
automatically. This page says what each one is for, how a maintainer starts it, how to stop it, and
the steps for adding a new one.

Each workflow has a Markdown source under [`.github/workflows/`](../../.github/workflows/), compiled
by `make workflow-generate` to a `<id>.lock.yml` file next to it. The supply-chain and network policy
for all of them is in [`.github/aw/README.md`](../../.github/aw/README.md); the labels that drive
them are in [`label-taxonomy.md`](./label-taxonomy.md).

Elastic maintainers: operational procedures are in the internal runbook,
`elastic/cp-hosted-team` → `docs/stateful_applications/runbooks/agentic-workflows-runbook.md`.

## Workflows

| Workflow id | What it is for | How a maintainer starts it | Source |
|---|---|---|---|
| `issue-classifier` | Routes untriaged issues with one `needs-*` label and `triaged` | No start label | [`issue-classifier.md`](../../.github/workflows/issue-classifier.md) |
| `research-factory-issue` | Implementation research, posted as one comment on the issue | `research-factory` label | [`research-factory-issue.md`](../../.github/workflows/research-factory-issue.md) |
| `reproducer-factory-issue` | Bug reproduction; see [`reproducer-factory.md`](./reproducer-factory.md) | `reproducer-factory` label | [`reproducer-factory-issue.md`](../../.github/workflows/reproducer-factory-issue.md) |
| `change-factory-issue` | An OpenSpec change proposal for the issue | `change-factory` label, or a `/change-factory` comment | [`change-factory-issue.md`](../../.github/workflows/change-factory-issue.md) |
| `code-factory-issue` | An implementation pull request for the issue | `code-factory` label | [`code-factory-issue.md`](../../.github/workflows/code-factory-issue.md) |

The "How a maintainer starts it" column gives the usual start, not every trigger. Each workflow's
source defines all of them.

## Acceptance tests on factory pull requests

Reproducer-factory and code-factory pull requests show a **red** acceptance check until a
maintainer has read the diff and commented, with exactly this text:

```
buildkite test this
```

Each push to the branch needs a new comment, including **Update branch**. On a code-factory pull
request, wait for the changelog commit the factory adds after opening it before you comment, or the
suite runs twice. Change-factory pull requests are text only,
so their acceptance check passes without running anything. See
[Nothing runs until a maintainer asks](./reproducer-factory.md#nothing-runs-until-a-maintainer-asks).

## Stopping a workflow

Fastest first.

1. **Don't start it.** Don't apply its label, post `/change-factory`, or dispatch it. The
   classifier has no start label; use step 2.
2. **Disable it and cancel its runs** (needs write access to the repository). These commands work
   from anywhere; no checkout is needed. Replace `<id>` with a workflow id from the table.

   ```bash
   # Stop new runs. This does not cancel runs that already started.
   gh workflow disable <id>.lock.yml --repo elastic/terraform-provider-ec

   # List every run that has not finished. The status filter runs on the server, so older
   # unfinished runs are found however many newer runs have completed. Repeat until it prints
   # nothing.
   for s in queued in_progress requested waiting pending; do
     gh run list --repo elastic/terraform-provider-ec --workflow <id>.lock.yml \
       --status "$s" -L 200 --json databaseId --jq '.[].databaseId'
   done

   # Cancel each id the list printed.
   gh run cancel <run-id> --repo elastic/terraform-provider-ec
   ```

   `gh aw disable <id>` does the same from an up-to-date checkout, but it cancels only in-progress
   runs, in gh's default repository. Run the list and cancel commands above after it.
3. **Disable all five.** Run step 2 for each id: `issue-classifier`, `research-factory-issue`,
   `reproducer-factory-issue`, `change-factory-issue`, `code-factory-issue`.

Don't disable GitHub Actions for the whole repository: that also stops `go.yml` and the required
checks.

To turn a workflow back on, name its id and watch its next run. Always name the ids: `gh aw enable`
with no ids also re-enables workflows that were turned off on purpose.

```bash
gh workflow enable <id>.lock.yml --repo elastic/terraform-provider-ec
```

## Adding a new agentic workflow

1. Set explicit `timeout-minutes` and `concurrency`. Every workflow sets both, and
   `make workflow-test` fails if one is missing.
2. Add a row to the table above and update the internal operator runbook. Then run
   `make workflow-generate` and `make workflow-test`, and commit the regenerated lock.
3. If the workflow opens pull requests, set `allowed-files` under `create-pull-request` to the
   paths its scope covers. Then make sure its branch either never gets an acceptance run until a
   maintainer asks, as `code-factory/` and `reproducer-factory/` branches do, or changes only text
   that the acceptance pipeline skips, as `change-factory/` does. See
   [Acceptance tests on factory pull requests](#acceptance-tests-on-factory-pull-requests).
   `make workflow-test` checks both.
