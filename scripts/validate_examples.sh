#!/usr/bin/env bash

set -ex

# Configure Terraform to use the local filesystem mirror for elastic/ec
# so that validation works even when the version isn't published yet.
CLI_CONFIG=$(mktemp)
cat > "${CLI_CONFIG}" <<EOF
provider_installation {
  filesystem_mirror {
    path = "${HOME}/.terraform.d/plugins"
  }
  direct {
    exclude = ["registry.terraform.io/elastic/ec"]
  }
}
EOF
export TF_CLI_CONFIG_FILE="${CLI_CONFIG}"

# Every directory under examples/ that holds Terraform files. The per-entity
# examples live one level below examples/resources and examples/data-sources, so
# walking only the top level left them out of the validation.
list_examples() {
    find examples -name '*.tf' -type f -exec dirname {} \; | sort -u
}

if [ "${1:-}" = "--list" ]; then
    list_examples
    exit 0
fi

EXAMPLES=$(list_examples)
BASEPATH=$(pwd)

for example in ${EXAMPLES}; do
    cd ${BASEPATH}/${example}
    # A committed lock file pins HashiCorp providers to reviewed versions and hashes; init still adds
    # elastic/ec (served from the local mirror, so its hashes differ per build), so restore the
    # committed file afterwards to keep the work tree clean.
    lock_backup=""
    if [ -f .terraform.lock.hcl ]; then
        lock_backup=$(mktemp)
        cp .terraform.lock.hcl "${lock_backup}"
    fi
    restore_lock() {
        if [ -n "${lock_backup}" ]; then
            mv "${lock_backup}" .terraform.lock.hcl
        fi
    }
    terraform init || { restore_lock; exit 1; }
    terraform validate || { restore_lock; exit 1; }
    restore_lock
done

rm -f "${CLI_CONFIG}"
