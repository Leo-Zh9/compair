#!/usr/bin/env bash
# Runs the checks behind results/real/findings-draft.md, one compair run at a time.
# Needs the pairs fetched (python3 datasets/fetch.py stealthburner-cw25-fix voron-tap-r6-r8)
# and the STL folders listed under "stl_checks" in datasets/manifest.json.
set -euo pipefail
cd "$(dirname "$0")/.."
export DO_NOT_TRACK=1
export COMPAIR_GEOM=${COMPAIR_GEOM:-$PWD/workers/geometry/.venv/bin/compair-geom}
export COMPAIR_CACHE=${COMPAIR_CACHE:-$PWD/.data/cache}
D=.data/datasets
R=results/real
LOG=$R/hunt.log

run() {  # name, command...
  local name=$1; shift
  local t0=$SECONDS
  "$@"
  echo "$name $((SECONDS - t0)) s" >> "$LOG"
}

run "stealthburner-cw25-fix diff" sh -c "services/api/bin/compair diff $D/stealthburner-cw25-fix/base.step $D/stealthburner-cw25-fix/head.step > $R/stealthburner-cw25-fix.md 2> $R/stealthburner-cw25-fix.err"
run "voron-tap-r6-r8 diff" sh -c "services/api/bin/compair diff $D/voron-tap-r6-r8/base.step $D/voron-tap-r6-r8/head.step > $R/voron-tap-r6-r8.md 2> $R/voron-tap-r6-r8.err"
run "voron-tap-r6 analyze" sh -c "services/api/bin/compair analyze $D/voron-tap-r6-r8/base.step > $R/voron-tap-r6.analyze.md 2>> $R/voron-tap-r6-r8.err"
run "voron-tap-r8 analyze" sh -c "services/api/bin/compair analyze $D/voron-tap-r6-r8/head.step > $R/voron-tap-r8.analyze.md 2>> $R/voron-tap-r6-r8.err"
