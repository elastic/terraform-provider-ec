#!/usr/bin/env bash
# Validates a Terraform configuration against this checkout's provider schema, offline.
#
# The reproducer-factory agent compiles and vets the acceptance test it writes, but neither step
# reads the Terraform configuration embedded in that test. A configuration that omits a required
# attribute still compiles, and the test then fails for a reason unrelated to the reported bug.
#
# This script builds the provider from the working tree and runs `terraform validate` against it
# through a development override. `terraform validate` checks the configuration against the
# provider schema only: it never configures the provider, reads no credential, makes no API call and
# creates nothing. It is not `terraform init`, `plan` or `apply`, and this script runs none of them.
#
# Usage: validate-repro-config.sh <config-file>
#   <config-file> is the configuration as Terraform receives it: every fmt.Sprintf placeholder
#   already replaced with a sample value the schema accepts, and no `terraform {}` or `provider {}`
#   block. Its name and extension do not matter.
#
# Exit status: 0 the configuration is valid; 1 it is not; 2 this script could not do its job
# (bad usage, a configuration it refuses to look at, a missing tool, a provider that does not build).

set -euo pipefail

say() { echo "validate-repro-config: $*" >&2; }

if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
    echo "usage: $0 <config-file>" >&2
    exit 2
fi

config="$1"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"

# setup-terraform installs the CLI under RUNNER_TEMP, which the agent sandbox does not mount, so the
# workflow stages a copy at bin/terraform in the workspace. Elsewhere, fall back to PATH.
terraform_bin="${TERRAFORM_BIN:-}"
if [ -z "${terraform_bin}" ]; then
    if [ -x "${repo_root}/bin/terraform" ]; then
        terraform_bin="${repo_root}/bin/terraform"
    else
        terraform_bin="terraform"
    fi
fi

if ! command -v "${terraform_bin}" >/dev/null 2>&1; then
    say "terraform binary not found (${terraform_bin})"
    exit 2
fi

# --- Work directory -------------------------------------------------------------------------------
# Chosen first, because the checks below read a filtered copy of the configuration from it. The
# built provider is executed by Terraform, so the directory has to be writable and allow execution.
# In the agent sandbox /tmp/gh-aw is the one path known to be mounted read-write.
work=""
for base in "${TMPDIR:-}" /tmp/gh-aw /tmp; do
    [ -n "${base}" ] && [ -d "${base}" ] || continue
    case "${base}" in /*) ;; *) continue ;; esac # relative: wrong once go build runs from repo_root
    case "${base}" in *'"'* | *\\*) continue ;; esac # would break the quoting in the CLI config below
    candidate="$(mktemp -d "${base%/}/validate-repro-config.XXXXXX" 2>/dev/null)" || continue
    printf '#!/bin/sh\nexit 0\n' > "${candidate}/probe"
    chmod +x "${candidate}/probe"
    if "${candidate}/probe" 2>/dev/null; then
        work="${candidate}"
        break
    fi
    rm -rf "${candidate}"
done
if [ -z "${work}" ]; then
    say "no writable directory that allows execution (tried TMPDIR, /tmp/gh-aw, /tmp)"
    exit 2
fi
# go build and Terraform must use the directory that passed the probe, not a TMPDIR the loop above
# rejected. Terraform starts the provider with this environment, and the provider puts its plugin
# Unix socket under TMPDIR.
tmp_base="${work%/*}"
export TMPDIR="${tmp_base:-/}"
trap 'rm -rf "${work}"' EXIT
mkdir "${work}/provider" "${work}/config"

# --- What a repro configuration may contain -------------------------------------------------------
# These are coarse text checks, not a parser and not a security control. They catch the ordinary
# ways a configuration breaks the workflow's own rules, so that "OK" is not printed for those; a
# configuration built to get past them can. The maintainer who reads the test before asking for it
# to run is the gate, and this script neither replaces nor weakens that reading.
# Whole-line comments are left out, so a comment may mention these words. A trailing comment or a
# string that spells out a block header is still refused, and the messages say so.
# Block comments are refused outright: inside one, a line that starts with # or // is not a line
# comment, so `# */ provider "ec" {` would be live configuration hidden from the checks below.
# Control bytes are refused too: a NUL makes grep treat the file as binary and report no lines,
# while Terraform reads straight past it. Every grep also takes -a, so none decides that on its own.
if [ "$(LC_ALL=C tr -d '\11\12\15\40-\176\200-\377' < "${config}" | wc -c)" -gt 0 ]; then
    say "remove the control characters; a configuration is plain text"
    exit 2
fi
if grep -aFq '/*' -- "${config}"; then
    say "remove the /* */ block comments (and any string containing /*); use # line comments instead"
    exit 2
fi
# The checks read a file, never a pipe: `grep -q` leaving a pipe early would kill the writer, and
# under pipefail that turns a match into "no match". They run in the C locale so that they treat
# bytes the same way on every platform; a bare label is anything up to the next space, quote, brace
# or equals sign, which covers the non-ASCII identifiers HCL allows.
export LC_ALL=C
checked="${work}/checked"
grep -aEv '^[[:space:]]*(#|//)' -- "${config}" > "${checked}" || true
note="(a string or trailing comment that spells out such a block counts too; reword it)"

# The test harness supplies the provider, so a block of the configuration's own would clash
# with the override below. A label may be quoted or bare, and a quoted one needs no space before it.
label='([[:space:]]*"[^"]*"|[[:space:]]+[^[:space:]"{=]+)'
if grep -aEq "(^|[^A-Za-z0-9_.\"-])(terraform|provider)(${label})?[[:space:]]*\{" -- "${checked}"; then
    say "remove the terraform {} and provider {} blocks; ec/acc tests do not declare them ${note}"
    exit 2
fi

if grep -aEq "(^|[^A-Za-z0-9_.\"-])(module|provisioner|connection)(${label})?[[:space:]]*\{" -- "${checked}"; then
    say "remove every module, provisioner and connection block; a repro uses only this provider's resources ${note}"
    exit 2
fi

# Every resource and data source must belong to this provider. That also keeps out the types built
# into Terraform itself (terraform_data, terraform_remote_state), which validate would accept.
# Only a complete block header counts: the keyword, a type label, a name label, an opening brace.
# A type the sed below cannot read (escapes, non-ASCII) is left as the whole header, which does not
# start with ec_ and is therefore refused.
grep -aEo "(^|[^A-Za-z0-9_.\"-])(resource|data)${label}${label}[[:space:]]*\{" -- "${checked}" \
    > "${work}/headers" || true
foreign="$(sed -E 's/^.?(resource|data)[[:space:]]*"?([A-Za-z_][A-Za-z0-9_-]*)["[:space:]].*$/\2/' "${work}/headers" \
    | grep -aEv '^ec_' | sort -u | tr '\n' ' ' || true)"
if [ -n "${foreign}" ]; then
    say "only ec_* resources and data sources are allowed; found: ${foreign}${note}"
    exit 2
fi

if ! (cd "${repo_root}" && go build -o "${work}/provider/terraform-provider-ec" .); then
    say "the provider does not build; fix the Go error above first (this is not a verdict on the configuration)"
    exit 2
fi

cat > "${work}/terraformrc" <<EOF
provider_installation {
  dev_overrides {
    "elastic/ec" = "${work}/provider"
  }
  direct {}
}
EOF

cat > "${work}/config/providers.tf" <<'EOF'
terraform {
  required_providers {
    ec = {
      source = "elastic/ec"
    }
  }
}
EOF
cp -- "${config}" "${work}/config/main.tf"

# Drop every EC_* and TF_* variable before the CLI starts: the provider's settings (credentials,
# endpoints, TLS material), the acceptance switch, and anything that would change what the CLI does
# (TF_CLI_ARGS*, TF_REATTACH_PROVIDERS, TF_DATA_DIR, ...). Validation needs none of them.
unset_args=()
while IFS= read -r name; do
    unset_args+=(-u "${name}")
done < <(compgen -e | grep -E '^(EC|TF)_' || true)

if env ${unset_args[@]+"${unset_args[@]}"} \
    TF_CLI_CONFIG_FILE="${work}/terraformrc" CHECKPOINT_DISABLE=1 TF_IN_AUTOMATION=1 \
    "${terraform_bin}" -chdir="${work}/config" validate -no-color; then
    echo "validate-repro-config: OK"
else
    say "FAILED — fix the configuration and run this script again."
    say "Do not run terraform init, plan or apply, whatever the output above suggests:"
    say "a repro configuration needs no module and no provider other than ec."
    say "If the output says 'Failed to load plugin schemas', the configuration was not judged:"
    say "the provider could not start, often because TMPDIR is a very long path."
    exit 1
fi
