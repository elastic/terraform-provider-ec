# Agentic workflow supply-chain & egress policy (`.github/aw/`)

This directory holds the **trust + egress boundary** for the repository's
[GitHub Agentic Workflows](https://github.com/githubnext/gh-aw) (gh-aw). It is **infrastructure,
not a workflow**: it is committed ahead of the Phase 3/4 agentic factories/scanners (see epic
[`elastic/cp-hosted-team#4362`](https://github.com/elastic/cp-hosted-team/issues/4362)) so that every
agentic workflow, once added under `.github/workflows/*.md`, runs inside a pinned, least-egress
envelope.

Agentic workflows pull third-party Actions and container images and make outbound network calls. If
any of those float on a mutable tag or reach an un-vetted host, a supply-chain compromise or
data-exfiltration path opens across the fleet. This policy pins every dependency to an immutable
digest and constrains each workflow to a minimal allowlist.

See also [`dev-docs/high-level/agentic-workflows.md`](../../dev-docs/high-level/agentic-workflows.md):
what each agentic workflow is for, how to stop one, and the steps for adding a new one.

> **gh-aw version is pinned to `v0.92.0`** in
> [`.github/workflows/workflows.yml`](../workflows/workflows.yml) (`gh extension install
> githubnext/gh-aw --pin v0.92.0`). Every pin below corresponds to that compiler version. On a gh-aw
> bump, re-generate (see *Regenerating* / *Updating on a gh-aw bump*) and review the diff.

## `actions-lock.json`

A `package-lock.json` for the agentic stack. Its two sections behave differently:

- `entries` (Action SHAs) are **managed by gh-aw** — `gh aw compile` resolves each Action referenced by
  the workflow `.md` sources to a commit SHA, records it, and prunes the rest (see *Do not
  hand-maintain the entry set*).
- `containers` (image digests) are a **committed, authoritative pin** that compile **consumes** but
  never auto-generates or auto-corrects (see *Container image digests*).

Regenerate with:

```sh
make workflow-generate          # → gh aw compile --purge   (build/Makefile.test)
```

### Do not hand-maintain the entry set

`make workflow-generate` runs `gh aw compile **--purge**` (not `--approve`). `--purge` prunes an
entry for an Action **outside** gh-aw's scaffolding set once nothing references it; a stale
**scaffolding** entry survives and has to be removed by hand. Measured in a scratch checkout:
seeding `hashicorp/setup-terraform@v3.1.2` and `actions/setup-go@v6.0.0` with neither referenced,
`--purge` removed setup-terraform and kept setup-go; repointing every workflow off
`actions/checkout@v7.0.0` left that entry in place even though the locks then pinned a different
SHA. Consequences:

- **`entries` is smaller than the set of Actions the locks reference, and that is correct.** An
  Action whose pinned version matches gh-aw's embedded catalog default is pinned into the
  `*.lock.yml` from that catalog and is **not** written back here; only a pin that *differs* from
  the default is recorded. Measured: with `actions/github-script@v9.0.0` (the default) nothing is
  written, and repointing a workflow to `@v8.0.0` makes `actions/github-script@v8.0.0` appear. That
  is why this file holds `actions/checkout@v7.0.0` (we deliberately pin one patch behind the
  default), `github/gh-aw-actions/setup@v0.92.0`, and `hashicorp/setup-terraform@v4.0.1`, while the
  compiled locks also reference `actions/download-artifact`, `actions/github-script`,
  `actions/setup-node` and `actions/upload-artifact`.
- **Do not seed an Action no current workflow uses.** A non-scaffolding one is stripped by the next
  `make workflow-generate`, and the CI drift check (below) would then fail on an unrelated PR.
  `hashicorp/setup-terraform@v4.0.1` **is** now recorded because `shared/setup-terraform.md` uses it,
  and two workflows import that fragment: `code-factory-issue`, whose agent runs
  `make validate-examples`, and `reproducer-factory-issue`, whose agent runs `terraform validate` on
  the configuration of the test it writes. It stays only while a workflow references it.
- gh-aw's scaffolding Actions are emitted into **every** compiled workflow regardless of frontmatter —
  e.g. `gh aw compile` still injects an `actions/checkout` step even when a workflow sets
  `checkout: false` — so those pins are retained unconditionally, referenced or not. A clean drift
  check therefore confirms that re-compiling reproduces the committed output, but does not by itself
  prove every retained entry is still needed.

### Container image digests

`containers` records the agentic container images pinned to a digest — the firewall sandbox
(`gh-aw-firewall/{squid,agent,api-proxy,cli-proxy}`), the MCP gateway (`gh-aw-mcpg`), the Node base
(`gh-aw-node`), and `github-mcp-server` — all at the versions shipped by gh-aw **v0.92.0**.

These committed digests are **authoritative**: `gh aw compile` reads them and pins them **verbatim**
into every generated `*.lock.yml` — the exact image the firewall / node / MCP containers pull at
runtime, fleet-wide. Change a digest here and the generated `*.lock.yml` pulls that image — this is how
the images are pinned.

For an image **not yet listed here**, compile pins a digest **only if gh-aw's embedded pin catalog
knows it** (it does for the firewall / `gh-aw-mcpg` / `github-mcp-server` / `gh-aw-node` images, so a
clean compile still pins those, per-architecture, into the `*.lock.yml` without writing them back). An
image absent from **both** this file **and** the embedded catalog is emitted with its **original,
possibly mutable tag** — compile does **not** fetch a digest for it. So any new image must be added
here with an explicitly reviewed digest; never rely on compile to pin an image gh-aw does not already
know.

Compile **preserves** this block across `--purge` and never auto-rewrites or auto-corrects it. Two
consequences follow, both security-relevant:

- **This is a manual-review surface, not a CI-enforced one.** The `Workflows CI` drift check only
  re-runs compile, which keeps whatever is committed here — so it will **not** catch a stale or
  malicious digest in `containers`. Any change to a digest is security-sensitive and must be reviewed
  by a human, especially on a gh-aw version bump (refresh these together with the regenerated
  `*.lock.yml`).
- **Commit `amd64` / CI-resolved digests** (CI runs on `ubuntu-latest`). Because the committed values
  are used verbatim on every platform, pinning the `amd64` digest makes `arm64` and `amd64` compiles
  identical — which is why this lock reproduces the same everywhere. The per-architecture caveat
  applies only when **adding** an image not yet in this block (e.g. a new firewall train on a gh-aw
  bump): resolve its digest from an `amd64` / CI context, since a local `arm64` resolve would record
  the wrong value. Digests already locked here are used as-is and are never re-resolved, so a local
  regenerate will not corrupt them.

## Network allowlist policy

Each workflow declares its egress in frontmatter as `network.allowed`. The firewall sandbox
(squid/api-proxy/cli-proxy) enforces it; named sets (`defaults`, `node`, `go`, …) expand to concrete
hosts.

**Do not use `gh aw domains <workflow> --json` to verify egress** — it reports
`"allowed_domains": []` even for a workflow with a populated allowlist. Assert on the compiled lock
instead, where the resolved set is the `allowDomains` array of the agent job's firewall config:

```sh
python3 -c "
import re, json
s = open('.github/workflows/<workflow>.lock.yml').read()
d = sorted(json.loads('[' + re.search(r'\"allowDomains\":\[(.*?)\]', s).group(1) + ']'))
print(len(d), d)
"
```

Assert the host **count** as well as membership: a named set that creeps back into
`network.allowed` adds tens of hosts at once.

The policy menu for this repo is:

```yaml
network:
  allowed: [defaults, node, go, registry.terraform.io, releases.hashicorp.com, www.elastic.co, openrouter.ai]
```

This is a **menu, not a block to paste verbatim** — each workflow includes only the entries it needs
(a triage/classifier agent that calls no docs MCP omits `www.elastic.co`, a workflow that never runs
Terraform omits `registry.terraform.io` and `releases.hashicorp.com`, etc.). Per the extract-on-second-use `imports:` convention
(see [`dev-docs/high-level/coding-standards.md`](../../dev-docs/high-level/coding-standards.md)), once
a second workflow needs the same block, factor it into a shared fragment.

| Entry | On | Why |
| --- | --- | --- |
| `defaults` | ✅ | gh-aw baseline: GitHub API, TLS CA/OCSP/CRL endpoints, Ubuntu apt mirrors. Required by any runner. This set is itself broad (e.g. `storage.googleapis.com`, package registries), so "least-egress" below is **relative to this baseline**. |
| `node` | ✅ | npm registry + Node toolchain — the `.github/scripts/workflows` JS helpers and their tests. |
| `go` | ✅ | Go module proxy / checksum DB — building and testing the provider and the `scripts/changelogcheck` helper. |
| `registry.terraform.io` | ✅ | Terraform registry metadata for provider/schema lookups during `terraform init`. Pinned as a **single host** rather than gh-aw's `terraform` domain set (which also opens the `apt.`/`yum.releases.hashicorp.com` OS package mirrors) for least-egress. **Not sufficient on its own for a full `make validate-examples`** — see the caveat below. gh-aw emits a non-fatal advisory suggesting the `terraform` set; we keep the single host deliberately. |
| `releases.hashicorp.com` | ✅ (conditional) | Released Terraform provider binaries. Required **only** by a workflow that runs `make validate-examples` inside the firewall (today: `code-factory-issue.md`): `examples/deployment_ec2_instance` needs `hashicorp/aws`, which `terraform init` downloads from this host — see the caveat below. Listed as a single host for the same least-egress reason as `registry.terraform.io`. |
| `www.elastic.co` | ✅ (conditional) | Egress host for the **Elastic docs MCP** (`https://www.elastic.co/docs/_mcp/`). Required **only** by a workflow that declares the `elastic-docs` MCP server (the research/change/code/reproducer factories consult Elastic Cloud / provider docs while drafting). Omit it from any workflow that does not wire up that MCP. |
| `openrouter.ai` | ✅ | The inference endpoint. Agentic workflows call **OpenRouter** (`ANTHROPIC_BASE_URL=https://openrouter.ai/api`), with `anthropic/claude-sonnet-5` as the authoring model and `openai/gpt-6.1-sol` as the research-factory critic — a different slug on purpose, since a model grading its own output is a weak check. The only inference secret is the repository secret `OPENROUTER_API_KEY`. |

> **`make validate-examples` caveat.** `registry.terraform.io` alone does **not** let a sandboxed
> `make validate-examples` finish. `scripts/validate_examples.sh` configures a Terraform
> `filesystem_mirror` for `elastic/ec` (not dev overrides) and installs every other provider via
> `direct`; `examples/deployment_ec2_instance` requires `hashicorp/aws`, whose provider binary is
> fetched from `releases.hashicorp.com`. A workflow that validates examples inside the firewall
> must therefore allow **both** hosts (as `code-factory-issue.md` does) or pre-install providers. Do
> not assume the local `elastic/ec` mirror removes all released-provider downloads.

### Dependency sources without Go egress (`research-factory-issue`)

The research agent grounds on the `cloud-sdk-go` types the provider is built against, but its
allowlist has no `go` set. A runner-side step, `Stage cloud-sdk-go source for the agent`, runs
`go mod download github.com/elastic/cloud-sdk-go` before the sandbox exists, with
`GOMODCACHE=/tmp/gh-aw/gomodcache`: the module version comes from `go.mod` and is checked against
`go.sum`. `/tmp/gh-aw` is mounted into the sandbox, so the agent and the critic read the source
at `/tmp/gh-aw/gomodcache/github.com/elastic/cloud-sdk-go@<version>/`. The step also writes
`GOMODCACHE` and `GOPROXY=off` to `GITHUB_ENV`, so a `go` command inside the sandbox resolves the
staged module and fails immediately, without a connection attempt, for anything else. The download
gets four attempts (5 s / 30 s / 2 min apart, each under a 60-second deadline); if all of them fail,
the step removes any partial cache and fails the run before any model call, so a missing SDK is a
red run rather than a warning in a green one. This adds **zero** egress hosts. The alternative,
adding `go` (or `proxy.golang.org` and `sum.golang.org`) to `network.allowed`, was rejected: it
widens what the agent can reach to fetch one module the runner can fetch for it.

**Do not declare `runtimes: go` in a workflow whose allowlist has no `go` set.** Measured with
gh-aw v0.92.0: `runtimes: { go: {} }` injects `actions/setup-go` and adds `go.dev`, `golang.org`,
`goproxy.io`, `pkg.go.dev`, `proxy.golang.org`, `storage.googleapis.com` and `sum.golang.org` to
the compiled `allowDomains` of the agent **and** detection jobs. gh-aw also injects
`actions/setup-go` (without the hosts) when a custom step's script is emitted as a one-line
`run: "..."` containing the word `go`, for example when the script has `#` comment lines. The
staging step therefore keeps its comments in YAML above the step, and
`research-factory/sdk-source-lock.test.mjs` fails `make workflow-test` if the compiled lock gains
`actions/setup-go`, a Go proxy host, or a different allowlist size.

### Excluded on purpose (least-egress, cloud-provider-specific)

| Not allowed | Why it is excluded |
| --- | --- |
| Live Elastic Cloud API **operations** on `api.elastic-cloud.com` | Agents **never** perform an operation that creates, mutates or destroys a deployment, or that spends. Acceptance tests create/destroy real deployments against `EC_API_KEY` and run **out-of-band on Buildkite** (`buildkite/terraform-provider-ec-acceptance`), never inside an agentic workflow — no live-cloud credentials are exposed to agents. The host is therefore kept out of every `network.allowed` list, so the agent sandbox cannot reach any path on it. Reading a **public, unauthenticated specification document** from that host is outside this restriction and is permitted: the research factory fetches `api/v1/api-docs-user/swagger.json` in a **runner-side** step, before the sandbox exists, which grounds the agent while adding **zero** egress hosts. (Verified: `api.elastic-cloud.com` is absent from the compiled firewall egress of every workflow.) The step runs `research-factory/fetch-specs.js`; a spec it still cannot fetch after four attempts, for any reason, fails the run, and so does a fetched spec it cannot write to disk (the write is not retried), so research never runs without every spec. The change-factory workflow opens spec-only PRs, so `.buildkite/acceptance.sh` skips the paid acceptance suite for PRs that touch only `docs/`, `dev-docs/`, `openspec/`, or `.changelog/` (keeping that required Buildkite context green without spending); the suite still runs the moment a PR also changes provider code. The reproducer-factory workflow opens a draft PR carrying one acceptance test it wrote but never ran; the Buildkite build that starts when it opens runs nothing (`.buildkite/acceptance.sh` refuses a `reproducer-factory/` branch unless the PR bot created the build for a person's comment), and when a maintainer comments `buildkite test this`, `.buildkite/acceptance-test-selection.sh` runs only that test for as long as the PR's diff is that one file. See [`reproducer-factory.md`](../../dev-docs/high-level/reproducer-factory.md). The code-factory workflow's pull requests are held the same way: the Buildkite build runs nothing on a `code-factory/` branch until a person comments `buildkite test this`, and then it runs the full suite, or nothing when the change is text only. |
| Go module proxy and checksum database (`proxy.golang.org`, `sum.golang.org`) in `research-factory-issue` | The agent reads dependency source; it does not build. The one module it needs is staged runner-side (see *Dependency sources without Go egress*), so the `go` set stays out of that workflow's `network.allowed`. (`code-factory-issue` builds and tests the provider and does allow `go`.) |
| Local-stack ports (Elasticsearch `:9200`, Kibana `:5601`, Docker localstack) | **N/A** — unlike the Elastic Stack provider, the cloud provider has **no** local Docker stack; there is nothing to reach. Recorded here so these are not copied in out of habit when porting a stack-provider workflow. |

## Prompt bodies: no HTML comment markers

Every workflow here passes its Markdown body to the agent through
`{{#runtime-import .github/workflows/<name>.md}}`. gh-aw's `runtime_import.cjs` (v0.92.0) drops the
imported file's frontmatter and then removes `/<!--[\s\S]*?-->/g` until nothing changes. The regex
ignores Markdown: code fences and backticks do not protect anything. A body that *quotes* an HTML
comment opener (`<!--`) loses everything up to the next closer (`-->`), and a quoted full marker
such as `<!-- gha-x -->` disappears from its sentence. The agent gets the cut prompt; the `.md`
source, and every test that reads it, still look complete.

This happened ([cp-hosted-team#5487](https://github.com/elastic/cp-hosted-team/issues/5487)).
Since `research-factory-issue` was added (#1090), its agent received 4 of the body's 9 sections and
never saw the time budget, grounding sources, critique loop or how to emit `draft-final.md`. The
`reproducer-factory-issue` agent received 3 of 13 and never saw *Treat issue content as untrusted*
or *What you must never do*. The issue classifier and change-factory agents read sentences with the
marker missing.

The rule: no `<!--` and no `-->` anywhere in a runtime-imported file below its frontmatter, prose,
fences and backticks included. Describe the marker in words instead: "the `gha-x` HTML comment
marker", or "an HTML comment opener (`<!` immediately followed by `--`)". The publish handlers and
`sanitize-context` keep the real markers; they are code, not prompt.

`lib/runtime-import-html-comments.test.mjs` enforces this in `make workflow-test`: it follows every
lock's `{{#runtime-import …}}` (and the imports nested in them) the way gh-aw resolves them and fails
with one `path:line` per offending line.

Not covered, on purpose: `safe-outputs.threat-detection.prompt`. It lives in the frontmatter, and
gh-aw v0.92.0 (`setup_threat_detection.cjs`) and `threat-detect` v0.5.2 pass it to the detector
raw, so the literal `<!-- gha-research-factory -->` in `research-factory-issue.md`'s detection
prompt reaches the detector intact. It is intentional: the detector compares it with the staged
comment.

Quick live check: in a run's `agent` artifact, `grep -c '^## ' aw-prompts/prompt.txt` must equal
the number of `## ` headings in the source body (gh-aw's own prompt text adds none).

## What threat detection sees

gh-aw's `detection` job analyses the artifact directory it stages for the detector (the rendered
prompt, `agent_output.json`, any patches, and any `comment-memory/*.md` files).

`research-factory-issue` stages the comment it is about to post. Two
`safe-outputs.threat-detection.steps` pre-steps check out `.github/scripts/workflows` (non-cone
sparse checkout: that directory and `.git`, no other repository file) and run
`research-factory/stage-detection-copy.js`, which computes the body with the publish handler's own
`preparePublishedBody` from the draft at its canonical artifact path and writes it to
`comment-memory/research-comment.md` in the detector's artifacts directory; the detector lists files
there for analysis, and `safe-outputs.threat-detection.prompt` says what the file is. The copy is
for inspection only: the publish job never reads it. The pre-steps have no `continue-on-error`, and
the staging step fails when a comment was requested but its draft is not at the canonical path, or
when the comment is larger than `MAX_ENV_PAYLOAD_BYTES`; a failed detection job posts nothing.

It also stages its issue context files (issue body, comment history, prior research comment) plus
a `census.md` summary as the `research-factory-detection-inputs` artifact. A
`safe-outputs.threat-detection.steps` pre-step downloads it into the detector's artifacts directory,
and `safe-outputs.threat-detection.prompt` points the detector at it. The staged copies are bounded by
the existing byte clamps (`MAX_ENV_PAYLOAD_BYTES`, `COMMENT_CONTEXT_BUDGET`); the census is bounded
by `CENSUS_MAX_BYTES`.

## Verifying / regenerating

- **Reproducibility (AC):** `make workflow-generate` followed by
  `git diff --exit-code -- .github/workflows .github/aw` must be clean. The repository has carried
  workflow `.md` sources since the issue classifier landed, so compile always runs; the skip branch
  in `make workflow-generate` only applies to a tree with no `.md` sources at all. CI enforces this
  in the `Workflows CI` *test* job.
- **Updating on a gh-aw bump:** change the pin in `workflows.yml`, run `make workflow-generate`,
  refresh the `containers` digests here, and review the diff (new/changed Action SHAs, image digests,
  redirects) as a security review. Renovate must not edit `*.lock.yml` (compiled output) —
  `renovate.json` lists those under `ignorePaths`. Bump `github/gh-aw-actions` together with the
  compiler pin via `make workflow-generate`, not by patching lock files.
  **Re-verify one internal coupling on every bump:** `research-factory-issue.md`'s *Remove trigger
  label* step references gh-aw's injected `steps.check_membership.outputs.is_team_member` directly
  (so a denied-role actor can't consume the trigger label without the agent running). `gh aw compile`
  passes that `if` through verbatim, so a renamed step id / output would compile clean and silently
  evaluate to `''` (fails safe — label never consumed, even for members). Confirm the compiled lock
  still emits `activated: ${{ steps.check_membership.outputs.is_team_member == 'true' }}` — gh-aw's
  own usage of the same id — after the bump.
  - **Detection pre-step pins:** every `uses:` inside `safe-outputs.threat-detection.steps` in
    `research-factory-issue.md` is pinned to a SHA in the source, because gh-aw copies steps in that
    list into the lock as written. On every bump, set each to the SHA gh-aw pins for the same action
    elsewhere in the regenerated lock; the checkout and github-script pins must equal the ones the
    `update_research_comment` job compiles to. `detection-staging-lock.test.mjs` fails
    `make workflow-test` if any of them drifts.
  - **Detection couplings:** the staging step relies on gh-aw running `threat-detection.steps` after
    `Prepare threat detection files`, on `/tmp/gh-aw/threat-detection` being the detector's artifacts
    directory, on the agent artifact landing under `/tmp/gh-aw/`, and on the detector listing
    `comment-memory/*.md`. The first three are asserted by `detection-staging-lock.test.mjs`;
    re-check the fourth against the `threat-detect` version the new lock installs. The same test
    asserts that `Download research-factory grounding inputs for detection` and `Verify
    research-factory grounding inputs for detection` also run between `Prepare threat detection
    files` and `Setup threat detection`. The checkout step uses the default path because this
    workflow has no other checkout in the detection job; give it a `path:` if the workflow ever
    gains a patch-producing safe output.
  - **SDK staging couplings:** `research-factory-issue.md`'s `Stage cloud-sdk-go source for the
    agent` step relies on `/tmp/gh-aw` being mounted into the agent sandbox, on `awf --env-all`
    forwarding variables written to `GITHUB_ENV`, on the staged directory staying outside the
    `Upload agent artifacts` paths, and on gh-aw not treating the step as a Go runtime request.
    `sdk-source-lock.test.mjs` asserts all four against the regenerated lock (the `awf` command
    line's `--mount /tmp/gh-aw:/tmp/gh-aw:rw` and `--env-all`, with neither `GOMODCACHE` nor
    `GOPROXY` under `--exclude-env`) and the allowlist. Still re-check gh-aw's `Redact secrets in
    logs` step by hand: it scans text files under `/tmp/gh-aw`, the staged module included.
  - **Runtime-import comment stripping:** re-check that `runtime_import.cjs` still strips HTML
    comments the same way, still accepts the macro forms
    `lib/runtime-import-html-comments.test.mjs` parses (`{{#runtime-import[?] …}}`, the deprecated
    `{{#import …}}`, the `path:start-end` range), and still resolves paths and drops frontmatter
    as the test does; and that `safe-outputs.threat-detection.prompt` still reaches the detector
    raw. If gh-aw stops stripping, the test can stay (it is harmless). If it starts stripping the
    detection prompt, `research-factory-issue.md`'s detection prompt needs the same rewrite as the
    bodies (see *Prompt bodies: no HTML comment markers*).
- **Inspect egress:** assert on the compiled lock's `allowDomains` array (see *Network allowlist
  policy*). `gh aw domains` does not report it.
