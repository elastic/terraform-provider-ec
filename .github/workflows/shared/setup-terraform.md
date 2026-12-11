---
# Shared `imports:` fragment: installs the Terraform CLI and stages it at bin/terraform in the
# workspace. setup-terraform installs under RUNNER_TEMP, which the AWF agent sandbox does not
# mount; the workspace is mounted, and .gitignore already excludes `bin`, so the staged binary is
# never committed. terraform_wrapper stays false: the wrapper is a Node shim, not the binary.
#
# Steps only, and no prompt text: gh-aw appends an imported fragment's body to the agent prompt,
# so this file's body is left empty. It declares no `network:` block either; an importer whose
# agent downloads providers (`terraform init`, `make validate-examples`) allows
# registry.terraform.io and releases.hashicorp.com in its own frontmatter.
#
# Imported by code-factory-issue (with shared/setup-dev.md, which puts bin/ on PATH and exports
# TERRAFORM_BIN) and reproducer-factory-issue (whose validate-repro-config.sh finds bin/terraform
# itself).
steps:
  - name: Setup Terraform CLI
    uses: hashicorp/setup-terraform@v4.0.1
    with:
      # Pinned (HCSEC-2026-64): without a version, setup-terraform installs the latest release on
      # every run. Keep in step with TERRAFORM_VERSION in .buildkite/acceptance.sh; Renovate
      # bumps both (see customManagers in renovate.json).
      # renovate: datasource=github-releases depName=hashicorp/terraform
      terraform_version: "1.17.3"
      terraform_wrapper: false
  - name: Stage the Terraform CLI for the agent sandbox
    run: |
      mkdir -p "$GITHUB_WORKSPACE/bin"
      cp "$(command -v terraform)" "$GITHUB_WORKSPACE/bin/terraform"
    shell: bash
---
