#!/usr/bin/env bash
set -euo pipefail
OUT="$RUNNER_TEMP/datum-report.md"
JSON_DIR="$RUNNER_TEMP/datum-json"
JSON_META="$RUNNER_TEMP/datum-json-meta"
: "${BASE:?Set base when running outside a pull request}" "${HEAD:?Missing head commit}"
# Resolve refs before passing them to the CLI. A missing revision must fail the job.
resolve() {
  if ! git rev-parse --verify --quiet --end-of-options "$1^{commit}"; then
    git fetch -q --no-tags origin -- "$1"
    git rev-parse --verify 'FETCH_HEAD^{commit}'
  fi
}
BASE=$(resolve "$BASE")
HEAD=$(resolve "$HEAD")
read -r -a specs <<< "$PATHS"
mkdir -p "$JSON_DIR"
: > "$JSON_META"
record_json() {
  printf '%s\0%s\0%s\0%s\0%s\0' "$1" "$2" "$3" "$4" "$5" >> "$JSON_META"
}
# A rename has two paths. NUL separators also preserve spaces, tabs and non-ASCII names.
git diff --name-status -z -M "$BASE" "$HEAD" -- "${specs[@]}" > "$RUNNER_TEMP/datum-files"
{
  echo "<!-- datum-revision-report -->"
  echo "## STEP review"
  echo
  echo "Datum · \`${BASE:0:10}\` → \`${HEAD:0:10}\`"
  echo
} > "$OUT"

n=0
comparison=0
failed=false
while IFS= read -r -d '' status && IFS= read -r -d '' old; do
  n=$((n + 1))
  new=$old
  case "$status" in
    A)
      printf -- '- Added `%s`\n' "${old//\`/}" >> "$OUT"
      record_json "$status" "" "$old" "" "added"
      continue ;;
    D)
      printf -- '- Deleted `%s`\n' "${old//\`/}" >> "$OUT"
      record_json "$status" "$old" "" "" "deleted"
      continue ;;
    R*) IFS= read -r -d '' new ;;
  esac
  echo >> "$OUT"
  comparison=$((comparison + 1))
  json_file="$JSON_DIR/$(printf '%06d' "$comparison").json"
  code=0
  "$DATUM" git -json-output "$json_file" -fail-on "$FAIL_ON" "$BASE" "$HEAD" "$old" "$new" >> "$OUT" || code=$?
  result_state=analyzed
  if (( code == 1 )); then
    failed=true
    result_state=review_required
    echo "**Review required.** This assembly matches the configured failure policy." >> "$OUT"
  elif (( code != 0 )); then
    failed=true
    result_state=comparison_failed
    printf '**Comparison failed** for `%s`. See the job log.\n' "${new//\`/}" >> "$OUT"
    json_file=""
  fi
  if [[ -n "${STL_DIR:-}" ]]; then
    echo >> "$OUT"
    if ! "$DATUM" reprint -stl "$STL_DIR" "$BASE" "$HEAD" "$old" "$new" >> "$OUT"; then
      echo "**Reprint check failed.** See the job log." >> "$OUT"
      failed=true
    fi
  fi
  record_json "$status" "$old" "$new" "$json_file" "$result_state"
done < "$RUNNER_TEMP/datum-files"
if (( n == 0 )); then echo "No CAD files changed." >> "$OUT"; fi
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
python3 "$SCRIPT_DIR/aggregate.py" "$BASE" "$HEAD" "$JSON_META" "$JSON_DIR" "$RUNNER_TEMP/datum-report.json"
cat "$OUT" >> "$GITHUB_STEP_SUMMARY"
echo "changed-files=$n" >> "$GITHUB_OUTPUT"
echo "failed=$failed" >> "$GITHUB_OUTPUT"
echo "json-report=$RUNNER_TEMP/datum-report.json" >> "$GITHUB_OUTPUT"
