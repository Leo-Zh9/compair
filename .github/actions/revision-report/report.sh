#!/usr/bin/env bash
set -euo pipefail
OUT="$RUNNER_TEMP/datum-report.md"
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
failed=false
while IFS= read -r -d '' status && IFS= read -r -d '' old; do
  n=$((n + 1))
  new=$old
  case "$status" in
    A|D)
      label=Added
      if [[ "$status" == D ]]; then label=Deleted; fi
      printf -- '- %s `%s`\n' "$label" "${old//\`/}" >> "$OUT"
      continue ;;
    R*) IFS= read -r -d '' new ;;
  esac
  echo >> "$OUT"
  code=0
  "$DATUM" git -fail-on "$FAIL_ON" "$BASE" "$HEAD" "$old" "$new" >> "$OUT" || code=$?
  if (( code == 1 )); then
    failed=true
    echo "**Review required.** This assembly matches the configured failure policy." >> "$OUT"
  elif (( code != 0 )); then
    failed=true
    printf '**Comparison failed** for `%s`. See the job log.\n' "${new//\`/}" >> "$OUT"
    continue
  fi
  if [[ -n "${STL_DIR:-}" ]]; then
    echo >> "$OUT"
    if ! "$DATUM" reprint -stl "$STL_DIR" "$BASE" "$HEAD" "$old" "$new" >> "$OUT"; then
      echo "**Reprint check failed.** See the job log." >> "$OUT"
      failed=true
    fi
  fi
done < "$RUNNER_TEMP/datum-files"
if (( n == 0 )); then echo "No CAD files changed." >> "$OUT"; fi
cat "$OUT" >> "$GITHUB_STEP_SUMMARY"
echo "changed-files=$n" >> "$GITHUB_OUTPUT"
echo "failed=$failed" >> "$GITHUB_OUTPUT"
