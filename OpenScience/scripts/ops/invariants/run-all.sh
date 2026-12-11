#!/usr/bin/env bash
# Runs every invariant proof in this directory (Z3 and Hypothesis scripts), one at a time, and exits non-zero when
# any proof fails; a failing script is listed, never skipped. The node:test proofs live in apps/server/test/invariants/.
#   PYTHON=/path/to/python scripts/ops/invariants/run-all.sh
set -u
here="$(cd "$(dirname "$0")" && pwd)"
python="${PYTHON:-python3}"
failed=()
for script in "$here"/*.py; do
  echo "== $(basename "$script")"
  if ! "$python" -I "$script"; then failed+=("$(basename "$script")"); fi
done
if [ "${#failed[@]}" -gt 0 ]; then
  echo "failed: ${failed[*]}"
  exit 1
fi
echo "all invariant scripts hold"
