#!/usr/bin/env bash
# Self-check for validate_examples.sh. Lists the example directories it selects;
# does not run terraform.

set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(dirname "$dir")"
script="$dir/validate_examples.sh"
fail=0

assert_contains() {
	local name="$1" needle="$2"
	if printf '%s\n' "$list" | grep -qx -- "$needle"; then
		echo "ok: $name"
	else
		echo "FAIL: $name (missing $needle)" >&2
		fail=1
	fi
}

assert_missing() {
	local name="$1" needle="$2"
	if printf '%s\n' "$list" | grep -qx -- "$needle"; then
		echo "FAIL: $name (unexpected $needle)" >&2
		fail=1
	else
		echo "ok: $name"
	fi
}

list="$(cd "$root" && "$script" --list 2>/dev/null)"

assert_contains "top-level example" "examples/deployment_ccs"
assert_contains "per-entity resource example" "examples/resources/ec_deployment/basic"
assert_contains "per-entity data source example" "examples/data-sources/ec_deployment"
assert_missing "examples/resources is not an example" "examples/resources"
assert_missing "examples/data-sources is not an example" "examples/data-sources"

empty=0
while IFS= read -r example; do
	[ -n "$example" ] || continue
	if ! compgen -G "$root/$example/*.tf" >/dev/null; then
		echo "FAIL: $example holds no Terraform files" >&2
		fail=1
		empty=1
	fi
done <<<"$list"
[ "$empty" -eq 0 ] && echo "ok: every listed directory holds Terraform files"

if [ "$fail" -ne 0 ]; then
	echo "validate_examples_test: FAILED" >&2
	exit 1
fi
echo "validate_examples_test: passed"
