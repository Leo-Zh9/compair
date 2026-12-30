#!/usr/bin/env bash
# Builds site/public/samples/ with the real pipeline:
#   1. the STEP files of each pinned revision pair, fetched once into .data/datasets
#   2. the report of `compair diff`. What the geometry kernel answered is kept in
#      services/api/internal/sample/testdata, so it is asked again only when its algorithms changed
#   3. the extraction and meshes that run left in the cache, packed for the browser
# Needs `make setup`. Usage: make samples, or site/scripts/build-samples.sh [name ...]
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
out="$repo/site/public/samples"
export COMPAIR_GEOM="${COMPAIR_GEOM:-$repo/workers/geometry/.venv/bin/compair-geom}"
export COMPAIR_CACHE="${COMPAIR_CACHE:-$repo/.data/cache}"
# A slow machine must not make a part "inconclusive". One pair of screws took 370 s of computing time.
export COMPAIR_EQUIVALENCE_BUDGET_S="${COMPAIR_EQUIVALENCE_BUDGET_S:-3000}"
records="$repo/services/api/internal/sample/testdata"
data="${COMPAIR_DATASETS:-$repo/.data/datasets}"

# Same key the Go runner uses: first 12 hex of sha256(last line of `compair-geom version`) and artifactCacheVersion.
version="$(printf '%s' "$("$COMPAIR_GEOM" version | tail -1)" | shasum -a 256 | cut -c1-12)-artifacts-v1"

names=("$@")
if [ ${#names[@]} -eq 0 ]; then
  while IFS= read -r n; do names+=("$n"); done < <(python3 -c 'import json,sys; [print(s["name"]) for s in json.load(open(sys.argv[1]))]' "$here/samples.json")
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$out" "$records"

for n in "${names[@]}"; do
  base="$data/$n/base.step"
  head="$data/$n/head.step"
  if [ "$n" = "gantry-review" ]; then
    base="$repo/examples/gantry-review/base.step"
    head="$repo/examples/gantry-review/head.step"
  fi
  [ -f "$base" ] && [ -f "$head" ] || python3 -I "$repo/datasets/fetch.py" "$n" >&2
  echo "== $n (can take many minutes when the geometry algorithms changed)" >&2
  "$repo/services/api/bin/sample-report" "$base" "$head" "$records/$n.json.gz" \
    "$repo/workers/geometry/compair_geom/limits.py" > "$tmp/$n.json"
  bsum="$(shasum -a 256 "$base" | cut -d' ' -f1)"
  hsum="$(shasum -a 256 "$head" | cut -d' ' -f1)"
  rm -rf "${out:?}/$n"
  python3 "$here/build_samples.py" --name "$n" --report "$tmp/$n.json" \
    --base-cache "$COMPAIR_CACHE/extract/$version/$bsum" \
    --head-cache "$COMPAIR_CACHE/extract/$version/$hsum" --out "$out"
done
node "$here/mark-samples.ts" "$out" "${names[@]}"

python3 "$here/build_index.py" "$here/samples.json" "$repo/datasets/manifest.json" "$out" "$repo/site/src/sample-index.json"
du -sh "$out"
