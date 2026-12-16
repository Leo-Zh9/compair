#!/usr/bin/env bash
# Builds site/public/samples/ with the real pipeline:
#   1. datum diff -format json on each pinned revision pair
#   2. the extraction and meshes that run left in the cache, packed for the browser
# Needs the STEP pairs fetched (datasets/fetch.py -> .data/datasets) and `make setup`.
# Usage: site/scripts/build-samples.sh [name ...]   (default: every sample in samples.json)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
out="$repo/site/public/samples"
export DATUM_GEOM="${DATUM_GEOM:-$repo/workers/geometry/.venv/bin/datum-geom}"
export DATUM_CACHE="${DATUM_CACHE:-$repo/.data/cache}"
datum="$repo/services/api/bin/datum"
data="${DATUM_DATASETS:-$repo/.data/datasets}"

# Same key the Go runner uses: first 12 hex of sha256(last line of `datum-geom version`).
version="$(printf '%s' "$("$DATUM_GEOM" version | tail -1)" | shasum -a 256 | cut -c1-12)"

names=("$@")
if [ ${#names[@]} -eq 0 ]; then
  while IFS= read -r n; do names+=("$n"); done < <(python3 -c 'import json,sys; [print(s["name"]) for s in json.load(open(sys.argv[1]))]' "$here/samples.json")
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$out"

for n in "${names[@]}"; do
  base="$data/$n/base.step"
  head="$data/$n/head.step"
  if [ "$n" = "gantry-review" ]; then
    base="$repo/examples/gantry-review/base.step"
    head="$repo/examples/gantry-review/head.step"
  fi
  [ -f "$base" ] && [ -f "$head" ] || { echo "missing $base or $head (run datasets/fetch.py)" >&2; exit 1; }
  echo "== $n: datum diff (can take several minutes)" >&2
  # exit code 1 only means changes were found with -fail-on; we do not pass it
  "$datum" diff -format json "$base" "$head" > "$tmp/$n.json"
  bsum="$(shasum -a 256 "$base" | cut -d' ' -f1)"
  hsum="$(shasum -a 256 "$head" | cut -d' ' -f1)"
  rm -rf "${out:?}/$n"
  python3 "$here/build_samples.py" --name "$n" --report "$tmp/$n.json" \
    --base-cache "$DATUM_CACHE/extract/$version/$bsum" \
    --head-cache "$DATUM_CACHE/extract/$version/$hsum" --out "$out"
done

python3 "$here/build_index.py" "$here/samples.json" "$repo/datasets/manifest.json" "$out" "$repo/site/src/sample-index.json"
du -sh "$out"
