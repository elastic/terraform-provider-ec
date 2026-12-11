# Review guidance for the Elastic Cloud Terraform provider

This repository is the Terraform provider for Elastic Cloud (Go, Terraform Plugin Framework).
Conventions are in `dev-docs/high-level/coding-standards.md` and `dev-docs/high-level/testing.md`;
read them when a change touches the area they cover.

Weigh these first, because they hurt existing users:

- **Breaking configuration changes.** Removing or renaming an attribute, changing its type, or
  making an Optional attribute Required breaks existing Terraform configurations. The PR's
  changelog entry, when added, must use `release-note:breaking-change`.
- **State shape changes.** Changing how an existing attribute is stored in state (type, nesting,
  list vs. set) needs a schema `Version` bump and a state upgrader (`ResourceWithUpgradeState`),
  or it must be called out as breaking. This includes the generated serverless schema files
  `ec/internal/gen/serverless/**/*_gen.go` (note `_gen.go`, which are reviewed; the `.gen.go`
  client and mocks are not).
- **Replacement and plan correctness.** A `RequiresReplace` plan modifier on an attribute the API
  can update in place destroys and recreates a deployment or project, which loses data. Flag new
  or widened `RequiresReplace`, defaults that differ from what the API returns (perpetual diffs,
  "Provider produced inconsistent result after apply"), and `UseStateForUnknown` on values the
  API can change.
- **Secrets.** API keys, passwords and tokens must be `Sensitive: true` in the schema and must not
  be logged or put in error messages.

Not findings on their own: making a Required attribute Optional, adding Computed to an Optional
attribute, adding a new Optional or Computed attribute, or changing only a `Description`.

Tests: acceptance tests (`TF_ACC=1`) create real, paid Elastic Cloud resources; Buildkite runs
them on pull requests. Check that new behaviour is covered by a unit test (`make unit`) or an
acceptance test under `ec/acc`; report missing tests only when neither covers it. Do not report a
missing local acceptance run as a defect.

Generated files are excluded from review; check their sources instead:

- `docs/` comes from `tfplugindocs` (`templates/`, schema `Description`s, `examples/`).
- `ec/internal/gen/serverless/client.gen.go` and `mocks/client.gen.go` come from `make gen`
  (`dev-docs/high-level/generated-clients.md`).
- `NOTICE` comes from `make notice`; `.github/workflows/*.lock.yml` from `gh aw compile`.

Changelog: authors add `.changelog/<PR number>.txt` in a commit after the PR is opened, and CI
(`PR Changelog Check`) enforces that it exists — do not report a missing changelog file. When the
file is present, check that its category fits the change: a user-visible fix or feature must not
be `release-note:none` (format: go-changelog, see `CONTRIBUTING.md`).

This sentence was added by the Libra smoke test (cp-hosted-team#5452) and is not part of the review guidance.
