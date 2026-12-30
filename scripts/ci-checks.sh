#!/usr/bin/env bash
# Checks CI runs after the unit tests. Each one exits non-zero on failure.
set -euo pipefail
cd "$(dirname "$0")/.."
BIN=services/api/bin
export COMPAIR_GEOM=${COMPAIR_GEOM:-$PWD/workers/geometry/.venv/bin/compair-geom}
export COMPAIR_CACHE=${COMPAIR_CACHE:-$PWD/.data/cache}
export DO_NOT_TRACK=1
OUT=$(mktemp -d)

echo "== revision comparison against fixture ground truth"
$BIN/bench-match -runs 1 -out "$OUT/a" >/dev/null 2>&1
python3 - "$OUT/a" <<'PY'
import glob, json, sys
r = json.load(open(glob.glob(sys.argv[1] + "/raw-*.json")[0]))
bad = [x["pair"] for x in r["results"] if x["matcher"] == "combined" and not x["difficult"]
       and (x["changes"].get("FP", 0) or x["changes"].get("FN", 0) or x["definitions"]["Incorrect"] or x["instances"]["Incorrect"])]
if bad:
    sys.exit(f"combined matcher disagrees with ground truth on {bad}")
print("combined matcher matches ground truth on every standard pair")
PY

echo "== interference on designed cases"
$BIN/compair analyze -exhaustive fixtures/interference/cases.step > "$OUT/cases.md"
grep -q "interference 6, inconclusive 0" "$OUT/cases.md" && grep -q "contact 5" "$OUT/cases.md" \
  || { cat "$OUT/cases.md"; echo "designed interference cases changed"; exit 1; }
echo "6 interference and 5 contact pairs, as designed"

echo "== incremental analysis agrees with full recomputation"
for p in c13_combined c14_interference c08_move_carriage; do
  printf '%s: ' "$p"
  $BIN/compair verify-incremental "fixtures/controlled/$p/base.step" "fixtures/controlled/$p/head.step"
done
