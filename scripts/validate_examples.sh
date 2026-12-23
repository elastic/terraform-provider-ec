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

BASEPATH=$(pwd)
WORKDIR=$(mktemp -d)
PROVIDER_TF="${WORKDIR}/_provider.tf"
trap 'rm -rf "${WORKDIR}"; rm -f "${CLI_CONFIG}"' EXIT

# The examples under examples/resources and examples/data-sources are fragments:
# they show one resource or data source and leave the provider to the reader's own
# configuration. A fragment that declares no provider gets one here so that init
# can resolve elastic/ec instead of looking for hashicorp/ec.
cat > "${PROVIDER_TF}" <<'EOF'
terraform {
  required_providers {
    ec = {
      source = "elastic/ec"
    }
  }
}

provider "ec" {}
EOF

# Every directory under examples/ that holds Terraform files. The per-entity
# examples live one level below examples/resources and examples/data-sources, so
# walking only the top level left them out of the validation.
list_examples() {
    find examples -name '*.tf' -type f -exec dirname {} \; | sort -u
}

# The resources a file declares, as type.name.
resource_keys() {
    sed -n 's/^resource "\([^"]*\)" "\([^"]*\)".*/\1.\2/p' "$1"
}

# Files an example expects the reader to supply. Staging an empty fixture keeps the
# example inside the gate instead of turning it into a silent pass.
reader_supplied() {
    case "$1" in
        service-account-key.json) echo "service account key the reader downloads from Elastic Cloud" ;;
    esac
}

# The only directories that hold alternatives: several files each declaring the same
# resource address, one configuration per file. Listed explicitly so that a duplicate
# address anywhere else is reported by Terraform instead of being split silently.
alternatives_dir() {
    case "$1" in
        examples/resources/ec_organization|examples/resources/ec_snapshot_repository) return 0 ;;
    esac
    return 1
}

# Examples that cannot be validated even with their supporting files, with the
# reason. An explicit list, printed at run time, so nothing is skipped silently.
exclusion_reason() {
    case "$1" in
        examples/resources/ec_deployment/with-o11y)
            echo "it is a delta on examples/resources/ec_deployment/basic and shares that example's ec_stack data source, so the two cannot be validated as one configuration" ;;
        examples/resources/ec_deployment_extension/with-file)
            echo "it hashes /path/to/plugin.zip, an absolute placeholder the reader replaces with their own bundle" ;;
    esac
}

# validate_unit <example dir> <file>...
# Copies the files into a scratch directory, adds a provider requirement when the
# unit has none, and runs init and validate there. A committed lock file is copied
# along so the pinned providers are the ones used, and the example directory is
# left untouched.
validate_unit() {
    local dir="$1"
    shift
    local unit
    unit=$(mktemp -d "${WORKDIR}/unit.XXXXXX")
    # The whole directory comes along, not only the Terraform files: examples read
    # supporting assets such as es.yaml, es_config.sh and files/content.json.
    local entry
    for entry in "${BASEPATH}/${dir}"/*; do
        [ -e "${entry}" ] || continue
        cp -R "${entry}" "${unit}/"
    done
    # An alternative is validated on its own: the other Terraform files of the
    # directory stay behind, its supporting assets do not.
    local tf keep base
    for tf in "${unit}"/*.tf; do
        [ -e "${tf}" ] || continue
        base="$(basename "${tf}")"
        keep=0
        for entry in "$@"; do
            [ "${entry}" = "${base}" ] && keep=1
        done
        [ "${keep}" -eq 1 ] || rm -f "${tf}"
    done
    if [ -f "${BASEPATH}/${dir}/.terraform.lock.hcl" ]; then
        cp "${BASEPATH}/${dir}/.terraform.lock.hcl" "${unit}/.terraform.lock.hcl"
    fi
    rm -rf "${unit}/.terraform" "${unit}/.terraform.tfstate.lock.info"
    if ! grep -qs 'required_providers' "${unit}"/*.tf; then
        cp "${PROVIDER_TF}" "${unit}/_provider.tf"
    fi
    # Terraform resolves file(), templatefile() and the file hashes during
    # validation, so every asset an example reads has to be present. The few files an
    # example leaves to the reader are staged as scratch fixtures inside the unit,
    # which keeps the example validated; any other missing asset is an error rather
    # than a silent pass.
    local ref base
    while IFS= read -r ref; do
        [ -n "${ref}" ] || continue
        [ -e "${unit}/${ref}" ] && continue
        base="$(basename "${ref}")"
        if [ -n "$(reader_supplied "${base}")" ]; then
            mkdir -p "$(dirname "${unit}/${ref}")"
            printf '{}\n' > "${unit}/${ref}"
            echo "staged a scratch ${ref} for ${dir}: the example leaves it to the reader"
        else
            echo "error: ${dir} reads ${ref}, which the repository does not hold" >&2
            rm -rf "${unit}"
            return 1
        fi
    done < <(sed -nE 's/.*(templatefile|filebase64sha256|filebase64|filemd5|file)\("([^"]*)".*/\2/p' "${unit}"/*.tf | sort -u)
    echo "validating ${dir}"
    ( cd "${unit}" && terraform init -backend=false && terraform validate )
}

validate_example() {
    local dir="$1"
    local files=()
    local f
    for f in "${dir}"/*.tf; do
        [ -e "${f}" ] || continue
        files+=("$(basename "${f}")")
    done

    # Anything that is not a known alternatives directory is one configuration, so a
    # duplicate resource address there fails validation instead of being split.
    if ! alternatives_dir "${dir}"; then
        validate_unit "${dir}" "${files[@]}"
        return
    fi

    # A directory that holds several files declaring the same resource shows
    # alternatives, not one configuration: examples/resources/ec_snapshot_repository
    # carries azure, gcs and s3 variants. Those cannot be applied together, so each
    # file is validated as its own configuration, together with the files that
    # declare no resource (locals, variables, outputs).
    local shared=()
    local key
    while IFS= read -r key; do
        [ -n "${key}" ] || continue
        local declaring=0
        for f in "${files[@]}"; do
            if resource_keys "${dir}/${f}" | grep -qx -- "${key}"; then
                declaring=$((declaring + 1))
            fi
        done
        if [ "${declaring}" -gt 1 ]; then
            shared+=("${key}")
        fi
    done < <(for f in "${files[@]}"; do resource_keys "${dir}/${f}"; done | sort -u)

    if [ "${#shared[@]}" -eq 0 ]; then
        validate_unit "${dir}" "${files[@]}"
        return
    fi

    # Everything that does not take part in a shared declaration travels with each
    # alternative: locals, variables, outputs, and resources no other file repeats.
    local helpers=()
    local shared_here
    for f in "${files[@]}"; do
        shared_here=0
        for key in "${shared[@]}"; do
            if resource_keys "${dir}/${f}" | grep -qx -- "${key}"; then
                shared_here=1
            fi
        done
        if [ "${shared_here}" -eq 0 ]; then
            helpers+=("${f}")
        fi
    done

    for f in "${files[@]}"; do
        local alternative=0
        for key in "${shared[@]}"; do
            if resource_keys "${dir}/${f}" | grep -qx -- "${key}"; then
                alternative=1
            fi
        done
        if [ "${alternative}" -eq 1 ]; then
            validate_unit "${dir}" "${f}" "${helpers[@]}"
        fi
    done
}

if [ "${1:-}" = "--list" ]; then
    list_examples
    exit 0
fi

for example in $(list_examples); do
    reason="$(exclusion_reason "${example}")"
    if [ -n "${reason}" ]; then
        echo "not validating ${example}: ${reason}"
        continue
    fi
    validate_example "${example}"
done
