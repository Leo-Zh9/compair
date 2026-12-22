#!/usr/bin/env bash
set -euo pipefail
OUT="$RUNNER_TEMP/datum-report.md"
JSON_DIR="$RUNNER_TEMP/datum-json"
JSON_META="$RUNNER_TEMP/datum-json-meta"
SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
# The formats Datum reads. Keep the default of the paths input in action.yml the same.
FORMATS="step stp iges igs brep stl obj 3mf gltf glb dae urdf xacro dxf"
: "${BASE:?Set base when running outside a pull request}" "${HEAD:?Missing head commit}"
# Resolve refs before passing them to the CLI. A missing revision must fail the job.
resolve() {
  if ! git rev-parse --verify --quiet --end-of-options "$1^{commit}"; then
    git fetch -q --no-tags origin -- "$1"
    git rev-parse --verify 'FETCH_HEAD^{commit}'
  fi
}
step_pair() {
  [[ "$1" =~ \.[sS][tT][eE]?[pP]$ && "$2" =~ \.[sS][tT][eE]?[pP]$ ]]
}
# Whether these pathspecs match a file in either revision.
tracked() {
  local empty
  empty=$(git hash-object -t tree /dev/null)
  ! git diff --quiet "$empty" "$HEAD" -- "$@" || ! git diff --quiet "$empty" "$BASE" -- "$@"
}
files="$RUNNER_TEMP/datum-files"
notes="$RUNNER_TEMP/datum-notes"
if [[ "${DATUM_PLANNED:-}" != true ]]; then
  given=$BASE
  BASE=$(resolve "$BASE")
  HEAD=$(resolve "$HEAD")
  # A pull request's base is the tip of its target branch. Compare from where the branch left it,
  # or changes merged there since would show up here in reverse. Any other base was chosen by the user.
  target=""
  if [[ -f "${GITHUB_EVENT_PATH:-}" ]]; then
    # -I: the working directory belongs to the pull request, so no module may load from it.
    target=$(python3 -I -c 'import json, sys
event = json.load(open(sys.argv[1]))
print(event.get("pull_request", {}).get("base", {}).get("sha", ""))' "$GITHUB_EVENT_PATH")
  fi
  if [[ -n "$target" && "$given" == "$target" ]]; then
    if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
      echo "::warning::This checkout is shallow, so the comparison may start from the wrong commit. Check out with fetch-depth: 0." >&2
    fi
    BASE=$(git merge-base "$BASE" "$HEAD" || echo "$BASE")
  fi
  # A line can mean several paths, or one path with spaces in it. Use both readings: the pull request
  # chooses the file names, so what they match must not decide which files are left out.
  specs=()
  while read -r line; do
    read -r -a parts <<< "$line"
    specs+=("${parts[@]}")
    if (( ${#parts[@]} > 1 )) && [[ "$line" != :* ]]; then specs+=("$line"); fi
  done <<< "$PATHS"
  git diff --raw -z --no-abbrev -M "$BASE" "$HEAD" -- "${specs[@]}" | python3 -I "$SCRIPT_DIR/select_files.py" "$notes" "$FORMATS" > "$files"
  if ! tracked "${specs[@]}"; then
    message="The paths input matches no file in this repository. Put a path that contains spaces on a line of its own."
    echo "::warning::$message" >&2
    printf '\n%s\n' "$message" >> "$notes"
  fi
fi
# Use the same immutable revisions and path list for setup and comparison.
if [[ "${1:-}" == --plan ]]; then
  exact=false
  reader=false
  while IFS= read -r -d '' status && IFS= read -r -d '' old; do
    new=$old
    case "$status" in
      A|D) continue ;;
      R*) IFS= read -r -d '' new ;;
    esac
    if step_pair "$old" "$new"; then exact=true; else reader=true; fi
  done < "$files"
  printf 'base=%s\nhead=%s\nexact=%s\nreader=%s\n' "$BASE" "$HEAD" "$exact" "$reader" >> "$GITHUB_OUTPUT"
  exit 0
fi
mkdir -p "$JSON_DIR"
: > "$JSON_META"
record_json() {
  printf '%s\0%s\0%s\0%s\0%s\0' "$1" "$2" "$3" "$4" "$5" >> "$JSON_META"
}
# A rename has two paths. NUL separators also preserve spaces, tabs and non-ASCII names.
{
  echo "<!-- datum-revision-report -->"
  echo "## Datum · CAD review"
  echo
  echo "Compared \`${BASE:0:10}\` → \`${HEAD:0:10}\`"
  echo
} > "$OUT"

SITE="$(cd "$SCRIPT_DIR/../../../site" && pwd)"
reader_ready=false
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
  exact=false
  if step_pair "$old" "$new"; then
    exact=true
    "$DATUM" git -json-output "$json_file" -fail-on "$FAIL_ON" "$BASE" "$HEAD" "$old" "$new" >> "$OUT" || code=$?
  else
    if [[ "$reader_ready" == false ]]; then
      # Install from the Action's lockfile, outside the pull request's working tree.
      if [[ -n "${GITHUB_ACTION_PATH:-}" ]]; then
        (cd "$SITE" && npm ci --ignore-scripts --omit=dev --no-audit --no-fund)
      fi
      reader_ready=true
    fi
    timeout 120s node "$SITE/scripts/review.mjs" --git "$old" "$new" "$BASE" "$HEAD" "$json_file" >> "$OUT" || code=$?
  fi
  result_state=analyzed
  if (( code == 1 )); then
    failed=true
    result_state=review_required
    echo "**Review required.** This revision matches the configured failure policy." >> "$OUT"
  elif (( code != 0 )); then
    failed=true
    result_state=comparison_failed
    printf '**Comparison failed** for `%s`. See the job log.\n' "${new//\`/}" >> "$OUT"
    json_file=""
  fi
  if [[ "$exact" == true && -n "${STL_DIR:-}" ]]; then
    echo >> "$OUT"
    if ! "$DATUM" reprint -stl "$STL_DIR" "$BASE" "$HEAD" "$old" "$new" >> "$OUT"; then
      echo "**Reprint check failed.** See the job log." >> "$OUT"
      failed=true
    fi
  fi
  record_json "$status" "$old" "$new" "$json_file" "$result_state"
done < "$files"
if (( n == 0 )); then echo "No CAD files changed." >> "$OUT"; fi
cat "$notes" >> "$OUT"
python3 "$SCRIPT_DIR/aggregate.py" "$BASE" "$HEAD" "$JSON_META" "$JSON_DIR" "$RUNNER_TEMP/datum-report.json"
cat "$OUT" >> "$GITHUB_STEP_SUMMARY"
echo "changed-files=$n" >> "$GITHUB_OUTPUT"
echo "failed=$failed" >> "$GITHUB_OUTPUT"
echo "json-report=$RUNNER_TEMP/datum-report.json" >> "$GITHUB_OUTPUT"
