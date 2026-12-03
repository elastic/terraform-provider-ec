# Libra AI code review

[Libra](https://github.com/elastic/libra) is Elastic's AI code reviewer. In this repository it
reviews pull requests and posts its findings as review comments, next to the Copilot review
requested by the "Copilot" ruleset (see [`copilot-ruleset.md`](./copilot-ruleset.md)). Both run
as a trial; whether to keep one, the other or both is tracked in
cp-hosted-team#TBD (filled in when the follow-up issue is filed).

Configuration lives in [`.libra/`](../../.libra/):

- [`settings.yaml`](../../.libra/settings.yaml) — which PRs, paths and skills are reviewed.
- [`instructions.md`](../../.libra/instructions.md) — review guidance specific to this provider.

Libra reads both files from `master` only. A PR that changes `.libra/` is reviewed with the
configuration already on `master`; the change takes effect after merge.

## Which pull requests are reviewed

Every non-draft pull request, whoever opened it, on open, on every push, on
ready-for-review, reopen and label changes. Drafts are skipped. A push that leaves the PR's diff
unchanged (for example a rebase with no conflict) is not reviewed again: Libra skips a diff it
has already reviewed on that PR. Agent-written PRs from the
change-factory and code-factory workflows are reviewed on purpose: a person has to approve them
anyway, and a second reviewer helps most there. Reproducer-factory PRs are drafts, so they are
not.

A PR with the `libra-skip` label is skipped. Removing the label starts a review of the current
head immediately, without waiting for the next push (unless Libra already reviewed the same
diff).

Renovate: [`renovate.json`](../../renovate.json) labels every Renovate PR `libra-skip` except
the serverless client generators group and major updates, which wait for a person and are
reviewed. The label follows the configuration, not whether a PR actually automerges: a PR whose
automerge Renovate disabled at runtime (for example "a matching PR was automerged previously")
still carries it. Renovate adds labels after it opens a PR, so Libra still reviews each labelled
Renovate PR once, on open; the later pushes carry the label and are skipped.

## What a review can and cannot do

- Every Libra review is a `COMMENT` review: no reviewer here can request changes (no
  specialists with `can_block` are configured), and Libra does not approve (`approve_on_clean`
  is left at its default, `false`).
- Libra sets two commit statuses: `Libra` (pending while reviewing, success when done or skipped,
  failure when the review failed) and `Libra Config Lint` (only on PRs whose diff changes
  `.libra/settings.yaml`, `.libra/instructions.md` or a specialist).
  Neither is a required check, so neither blocks a merge, including Renovate automerge.
- A failed or incomplete review can be rerun from its page on
  [libra.kibana.dev](https://libra.kibana.dev/) (**Rerun review**).

## Access

Libra's GitHub token for this repository (granted in `elastic/catalog-info`
`resources/github-token-policies/token-policy-libra.yaml`) has `contents`, `pull_requests` and
`statuses` write, and `issues` and `members` read. It posts reviews and commit statuses, and
resolves its own review threads once a later commit fixes the finding.

## What is excluded

`paths.exclude` in `settings.yaml` removes generated and vendored files from review and from
Libra's code search: `go.sum` files, `package-lock.json`, `NOTICE`, the oapi-codegen client and
mockgen mocks (`*.gen.go`), the serverless spec JSON and the vendored project API spec, the
generated `docs/`, and the gh-aw `.lock.yml` / `actions-lock.json` files. Their sources stay in
review (`templates/`, `examples/`, schema `Description`s, the generator inputs under
`ec/internal/gen/serverless/`).

The serverless schema files `ec/internal/gen/serverless/**/*_gen.go` are generated too but stay
in review: a regenerated schema is where a breaking change for existing users shows up. Do not
confuse them with the excluded `*.gen.go` client and mocks.

`skills.exclude` hides the workflow skills under `.agents/skills/` (OpenSpec lifecycle,
`pr-monitoring-loop`, `release`, the entity-requirements authoring skills) from reviewers;
`requirements-verification` and `schema-coverage` stay available. The list takes exact names:
add a new workflow skill there when you add it to `.agents/skills/`, or Libra loads it as review
guidance.

## Turning it off

Fastest first; any repository admin can do the first two.

1. One PR: add the `libra-skip` label.
2. Whole repository, immediately: Settings → Webhooks → the `libra.kibana.dev` hook → clear
   **Active** (or delete the hook).
3. Durably: set `enabled: false` in `.libra/settings.yaml` (a normal PR; it runs the paid
   acceptance suite).
4. Remove Libra's repository access: revert this repository's entry in `elastic/catalog-info`
   `resources/github-token-policies/token-policy-libra.yaml`.
