#!/usr/bin/env bash
# The offline half of the four-arm replication, end to end: card verification, the existing and verified-method arms, scoring,
# promotion decisions and the bundle an online arm is given. No model, no network. Usage: run_offline.sh OUT_DIR [online answers...]
# where each online answers argument is arm=path (native-dsh=..., retrieval=...), recorded by the operator from the bundle.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:?usage: run_offline.sh OUT_DIR [native-dsh=answers.jsonl retrieval=answers.jsonl]}"; shift
mkdir -p "$out"
cd "$here"
py() { python3 -B replication.py "$@"; }
py verify-cards --registration registration.json --out "$out/card-verification.json" > "$out/card-verification.stdout"
py bundle --registration registration.json --role all --out "$out/bundle-all.jsonl"
py execute --arm existing --registration registration.json --out "$out/answers-existing.jsonl"
py execute --arm verified-method --registration registration.json --cards-verification "$out/card-verification.json" --out "$out/answers-verified-method.jsonl"
answers=(--answers "existing=$out/answers-existing.jsonl" --answers "verified-method=$out/answers-verified-method.jsonl")
for extra in "$@"; do answers+=(--answers "$extra"); done
py score --registration registration.json --cards-verification "$out/card-verification.json" "${answers[@]}" --out "$out/report.json" > "$out/score.stdout"
for arm in verified-method existing; do
  node decide.mjs --report "$out/report.json" --registration registration.json --cards "$out/card-verification.json" --arm "$arm" --out "$out/decision-$arm.json" > /dev/null
done
echo "done: $out"
