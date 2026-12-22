#!/usr/bin/env bash
# Self-check for validate_examples.sh. Runs the script against a stub terraform that
# records what it was asked to validate, so nothing is downloaded and no provider is
# needed.

set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(dirname "$dir")"
script="$dir/validate_examples.sh"
work="$(mktemp -d)"
log="$work/log"
fail=0

cleanup() { rm -rf "$work"; }
trap cleanup EXIT

mkdir -p "$work/bin"
cat > "$work/bin/terraform" <<'STUB'
#!/usr/bin/env bash
echo "$1 $(ls | sort | tr '\n' ' ')" >> "$TF_LOG"
exit 0
STUB
chmod +x "$work/bin/terraform"

assert() {
	local name="$1" condition="$2"
	if [ "$condition" -eq 1 ]; then
		echo "ok: $name"
	else
		echo "FAIL: $name" >&2
		fail=1
	fi
}

units() { grep '^validate ' "$log" || true; }

TF_LOG="$log" PATH="$work/bin:$PATH" "$script" >/dev/null 2>&1
assert "the script runs to completion" "$([ -s "$log" ] && echo 1 || echo 0)"

listed="$(cd "$root" && "$script" --list 2>/dev/null | wc -l)"
validated="$(units | wc -l)"
assert "every listed example is validated, plus one unit per alternative" "$([ "$validated" -ge "$listed" ] && echo 1 || echo 0)"

# A fragment that declares no provider gets one, so init resolves elastic/ec rather
# than hashicorp/ec.
fragments="$(units | grep -c '_provider.tf' || true)"
assert "fragments are given a provider requirement" "$([ "$fragments" -gt 0 ] && echo 1 || echo 0)"

# A complete example keeps its own provider requirement and is validated as one unit.
ccs="$(units | grep -c 'deployment.tf outputs.tf' || true)"
assert "a complete example is validated as one unit" "$([ "$ccs" -ge 1 ] && echo 1 || echo 0)"

# A directory that holds alternatives is validated one alternative at a time, never
# two in the same unit.
for alt in resource-azure.tf resource-gcs.tf resource-s3.tf; do
	count="$(units | grep -c "$alt" || true)"
	assert "$alt is validated exactly once" "$([ "$count" -eq 1 ] && echo 1 || echo 0)"
done
both="$(units | grep -c 'resource-azure.tf.*resource-s3.tf' || true)"
assert "no unit holds two snapshot repository alternatives" "$([ "$both" -eq 0 ] && echo 1 || echo 0)"

if [ "$fail" -ne 0 ]; then
	echo "validate_examples_test: FAILED" >&2
	exit 1
fi
echo "validate_examples_test: passed"
