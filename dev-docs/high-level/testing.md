# Testing

The cloud provider has two test tiers with very different cost and safety profiles:

| Tier | Command | Credentials | Cost / duration | Safe to run locally? |
|------|---------|-------------|-----------------|----------------------|
| Unit | `env -u TF_ACC make unit` (alias `env -u TF_ACC make tests`) | none | seconds, free | Yes, always |
| Acceptance | `make testacc` (`TF_ACC=1`) | `EC_API_KEY` | **real money**; full suite ~25-30 min in CI | Targeted cases: yes (encouraged pre-PR); full suite: no (CI) |

Unlike the stack provider (`terraform-provider-elasticstack`), the cloud provider has
**no local Docker stack**. Acceptance tests run against the **live Elastic Cloud API**, provisioning
and destroying real deployments and serverless projects. All test wiring lives in
[`build/Makefile.test`](../../build/Makefile.test).

## Unit tests

- Run: `env -u TF_ACC make unittest` (or its alias `env -u TF_ACC make tests`). Agents must unset `TF_ACC`; a plain `make unit`/`make tests` with inherited `TF_ACC=1` executes `ec/acc` against the paid API.
- No credentials, no network to Elastic Cloud, always safe and fast when `TF_ACC` is unset.
- Acceptance tests are also safe to run without credentials: they fall back to a local mock of the Elastic Cloud API.
- Recipe: `go test $(TEST) $(TESTARGS) $(TESTUNITARGS)`, where `TEST ?= ./...` and
  `TESTUNITARGS ?= -timeout 10m -race -cover -coverprofile=reports/c.out`.
- Tests are co-located with the code as `*_test.go` files throughout `ec/…`.

## Acceptance tests

> ⚠️ **COST WARNING.** `make testacc` (and anything gated by `TF_ACC=1`) creates and destroys
> **real Elastic Cloud deployments** against the live API. Runs can last up to ~2 hours
> (`-timeout 120m`) and **cost real money**.

> ✅ **Run targeted cases locally before a PR.** Running the one or two `TestAcc…` cases that cover
> your change (see [Targeting a single test](#targeting-a-single-test)) is the expected pre-PR step —
> it gives faster feedback and costs far less than triggering the full suite on every push. Clean up
> with `make sweep` afterwards.
>
> 🚫 **Don't run the _full_ suite locally for routine iteration.** Agents **never** run
> acceptance tests (`TF_ACC`). The implementation loop never sets `TF_ACC`; in PR mode it
> recommends named local cases and confirms before `gh pr create` (skip = wait on Buildkite). Implementors, `openspec-verify-change`, and CI reuse never
> set `TF_ACC`. No live-cloud credentials are exposed to agents by default. The full suite runs
> automatically for every PR on the dedicated **Buildkite acceptance pipeline** (the GitHub Actions
> `go.yml` CI runs unit/lint/docs only). That Buildkite status is a **required** check on `master`,
> so a PR cannot merge — including Renovate automerge — until it is green.

Gating and recipe (from `build/Makefile.test`):

```make
testacc:
	test -n "$(strip $(value TEST_NAME))" || { echo "TEST_NAME must be non-empty"; exit 1; }
	TF_ACC=1 go test $(TEST_ACC) -v -count $(TEST_COUNT) -parallel $(TEST_ACC_PARALLEL) \
	  $(TESTARGS) -timeout 120m -run '$(value TEST_NAME)'
```

Defaults: `TEST_ACC ?= github.com/elastic/terraform-provider-ec/ec/acc`, `TEST_NAME ?= TestAcc`,
`TEST_COUNT ?= 1`, `TEST_ACC_PARALLEL ?= 12`. Tests skip themselves unless `TF_ACC=1` is set
(`requiresAPIConn` in [`ec/acc/acc_prereq.go`](../../ec/acc/acc_prereq.go)).

### Required environment

- `EC_API_KEY` — Elastic Cloud API key (the standard credential; see the "Generating an API Key"
  section of the top-level [`README.md`](../../README.md)). API-key vs. username/password is
  validated by `testAccPreCheck`. Username/password needs `EC_USER`/`EC_USERNAME` plus
  **`EC_PASSWORD`**: the precheck also accepts `EC_PASS`, the API client also accepts `EC_UPASS`,
  but only `EC_PASSWORD` is in both helpers.
- `EC_HOST` (optional) — override the API endpoint to target a non-prod / QA region. When unset it
  defaults to the production Elastic Cloud endpoint; setting a custom host also skips TLS
  verification. (`EC_ENDPOINT` is accepted as an alias.)

Acceptance fixtures are HCL `*.tf` files under
[`ec/acc/testdata/`](../../ec/acc/testdata/); the Go test files that drive them live in
[`ec/acc/`](../../ec/acc/). Created resources are named with the `terraform_acc_` prefix so the
sweepers can find them.

## Targeting a single test

Use `TEST_NAME` (matched by `go test -run`) to narrow a run to one `TestAcc…`, and `TESTARGS` for
any extra `go test` flags. Omitting `TEST_NAME` (or setting it to `TestAcc`) runs the **full**
suite — that is the Makefile default. `go test -run` is an unanchored regexp: use `^Name$` so
sibling tests with the same prefix do not run.

```sh
make testacc TEST_NAME='^TestAccDeployment_basic_tf$'
```

## Buildkite (per-PR acceptance)

Acceptance runs are wired through Buildkite, not run inline by contributors:

- [`.buildkite/pull-requests.json`](../../.buildkite/pull-requests.json) gates the
  `terraform-provider-ec-acceptance` pipeline: org users with `admin`/`write` (plus `renovate[bot]`)
  trigger it on commit or on a `build this` / `test this` comment. The pipeline always runs so the
  required `buildkite/terraform-provider-ec-acceptance` status is posted. Docs-only PRs still start
  an agent (`pre-command` still loads the API key) but skip `make testacc` and the `pre-exit` sweep.
- [`.buildkite/acceptance_pipeline.yml`](../../.buildkite/acceptance_pipeline.yml) defines the
  single "Acceptance tests" step running [`.buildkite/acceptance.sh`](../../.buildkite/acceptance.sh)
  on a `golang` image.
- `acceptance.sh` exits 0 without `make testacc` when the PR only touches `docs/` or `dev-docs/`
  (and writes `.buildkite/.skip-acceptance-sweep` so `pre-exit` does not sweep); otherwise it
  runs `make vendor`, installs the pinned Terraform CLI once (via `hc-install`, with retries) and
  exports `TF_ACC_TERRAFORM_PATH`, then runs `EC_API_KEY=$TERRAFORM_PROVIDER_API_KEY_SECRET make testacc`.
  Without `TF_ACC_TERRAFORM_PATH`, `terraform-plugin-testing` downloads its own Terraform CLI from
  checkpoint in **every** test, and any download hiccup (`chmod … no such file`, `text file busy`,
  HTTP 5xx) calls `os.Exit(1)` and fails the whole run with a bare `FAIL` and no `--- FAIL` line.
  The Terraform and `hc-install` versions are pinned in the script and bumped by Renovate.
- Branch protection on `master` requires **CLA**, **Unit**, **Validate OpenSpecs**,
  and `buildkite/terraform-provider-ec-acceptance`. The repository ruleset
  [Require Workflows Gate](https://github.com/elastic/terraform-provider-ec/rules/25594481)
  additionally requires **Workflows Gate**. GitHub auto-merge (used by Renovate) waits on
  those checks. **Workflows Gate** always reports: it passes when the Workflows CI Test
  job succeeds or is legitimately skipped, and fails when Test fails, so a red Test cannot
  merge. Non-major Renovate PRs are auto-approved as `github-actions[bot]` by
  [`.github/workflows/approve-renovate.yml`](../../.github/workflows/approve-renovate.yml) once
  Renovate enables auto-merge.
- The [`pre-command`](../../.buildkite/hooks/pre-command) hook loads the API key from Vault and
  exports `BUILD_ID` (which makes `make sweep` skip its interactive confirmation).
- The [`pre-exit`](../../.buildkite/hooks/pre-exit) hook sweeps afterward unless the docs-only
  skip file is present (see below).

The Buildkite result is a required check; merge is blocked until it is green.

Pull requests merge into `master` through a merge queue; a queue entry gets its own acceptance
build. See [`merge-queue.md`](./merge-queue.md).

## Sweepers

A passing acceptance test destroys the resources it created (Terraform's `CheckDestroy`). The
**sweepers** are the second line of defence: they reap `terraform_acc_`-prefixed resources that
**leaked** from a failed or interrupted run. `make sweep`:

```make
sweep:
	go test $(SWEEP_DIR) -v -sweep=$(SWEEP) $(SWEEPARGS) -timeout 60m
```

- Defaults: `SWEEP ?= us-east-1`, `SWEEP_DIR ?= $(TEST_ACC)`.
- Outside CI (`BUILD_ID` unset), the target prints a warning and prompts for confirmation before
  destroying anything (`ifndef BUILD_ID`); run it only against a development account. Buildkite's
  `pre-command` hook sets `BUILD_ID`, so CI skips the prompt.
- Registered sweepers (in `ec/acc/*_sweep_test.go`): `ec_deployments`, `ec_serverless_projects`,
  and `ec_deployment_traffic_filter`. The **deployment** and **serverless-project** sweepers only
  delete resources **older than 3h** (`deploymentStaleAfter` / `serverlessProjectStaleAfter`), so
  they never remove a still-running build's resources; the traffic-filter sweeper deletes all
  matching filters.
- **CI cleans up automatically:** Buildkite's `pre-exit` hook (on the `acceptance-tests` step) runs
  `SWEEPARGS='-sweep-run=ec_deployments,ec_serverless_projects' make sweep` after every acceptance
  build except docs-only skips (`.buildkite/.skip-acceptance-sweep`) — so stale deployments
  **and** projects are reaped on exit regardless of pass/fail. (The `acceptance.sh` step itself
  only runs `make vendor`, the one-time Terraform install, and `make testacc`, or exits early on
  docs-only PRs.)
- **When to run manually:** after a *local* acceptance failure that may have left dangling
  infrastructure, or to reclaim serverless quota (see below).

## Known flake — serverless project quota (HTTP 403)

Serverless-project acceptance tests can intermittently fail with an HTTP `403` response reporting
`project limit [100]` reached. This is an **environmental serverless-quota** condition (too many
leftover projects in the shared org), **not a defect in the change under test**. Do not "fix" the
code to work around it — instead **run the sweepers** (`make sweep` filtered to
`ec_serverless_projects`) to reclaim quota and **retry** the acceptance run. Humans may retry
after sweep; the implementation loop never retries acc on its own.

## See also

- Contributor setup and PR flow: [`contributing.md`](./contributing.md)
- Test-coverage expectations: [`coding-standards.md`](./coding-standards.md)
- Where code lives: [`repo-structure.md`](./repo-structure.md)
- Common workflows: [`development-workflow.md`](./development-workflow.md)
