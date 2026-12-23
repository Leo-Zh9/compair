#!/usr/bin/env bash
set -euo pipefail
# The scripts run with -I, and the STEP tools without the variables that Python reads.
unset "${!PYTHON@}"
OUT="$RUNNER_TEMP/datum-report.md"
JSON_DIR="$RUNNER_TEMP/datum-json"
JSON_META="$RUNNER_TEMP/datum-json-meta"
SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
# The formats Datum reads. Keep the default of the paths input in action.yml the same.
FORMATS="step stp iges igs brep stl obj 3mf gltf glb dae urdf xacro dxf"
# Seconds for the whole review. The clock starts in the --plan step: when the installation is slow,
# the comparisons get less time and the comment still appears before the job limit of the workflow.
TIME_LIMIT=${DATUM_TIME_LIMIT:-220}
if [[ ! "$TIME_LIMIT" =~ ^[1-9][0-9]{0,5}$ ]]; then
  echo "::error::DATUM_TIME_LIMIT must be a whole number of seconds from 1 to 999999, without a unit. It is '$TIME_LIMIT'." >&2
  exit 1
fi
if [[ "${DATUM_PLANNED:-}" == true ]]; then started=$(< "$RUNNER_TEMP/datum-started"); else started=$(date +%s); fi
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
# The tip of the target branch, in a pull request.
target=""
if [[ -f "${GITHUB_EVENT_PATH:-}" ]]; then
  target=$(python3 -I -c 'import json, sys
event = json.load(open(sys.argv[1]))
print(event.get("pull_request", {}).get("base", {}).get("sha", ""))' "$GITHUB_EVENT_PATH")
fi
files="$RUNNER_TEMP/datum-files"
notes="$RUNNER_TEMP/datum-notes"
setup="$RUNNER_TEMP/datum-setup.json"
example="$RUNNER_TEMP/datum-example.json"
if [[ "${DATUM_PLANNED:-}" != true ]]; then
  given=$BASE
  BASE=$(resolve "$BASE")
  HEAD=$(resolve "$HEAD")
  # A pull request's base is the tip of its target branch. Compare from where the branch left it,
  # or changes merged there since would show up here in reverse. Any other base was chosen by the user.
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
  # A pull request that adds or changes the workflow of this run, and no file to review, gets an answer about
  # the repository instead. The files are then those of an earlier change, as an example.
  : > "$setup"
  : > "$example"
  workflow=${GITHUB_WORKFLOW_REF:-}
  workflow=${workflow%%@refs/*}
  workflow=${workflow#"${GITHUB_REPOSITORY:-}/"}
  # With another base the difference is not what the pull request changes.
  if [[ -n "$target" && "$given" == "$target" && -n "$workflow" && ! -s "$files" ]]; then
    change=$(git --literal-pathspecs diff --name-status --no-renames --diff-filter=AM "$BASE" "$HEAD" -- "$workflow")
    if [[ -n "$change" ]]; then
      if python3 -I "$SCRIPT_DIR/setup.py" "$FORMATS" "$BASE" "$HEAD" "${change:0:1}" "$((TIME_LIMIT / 10 + 1))" "$setup" "$files" "${specs[@]}"; then
        : > "$notes"
      else
        echo "::warning::Could not describe the repository." >&2
      fi
    fi
  fi
fi
statuses=() olds=() news=()
exact=false
reader=false
# A rename has two paths. NUL separators also preserve spaces, tabs and non-ASCII names.
while IFS= read -r -d '' status && IFS= read -r -d '' old; do
  new=$old
  if [[ "$status" == R* ]]; then IFS= read -r -d '' new; fi
  statuses+=("$status") olds+=("$old") news+=("$new")
  if [[ "$status" == [AD] ]]; then continue; fi
  if step_pair "$old" "$new"; then exact=true; else reader=true; fi
done < "$files"
# Use the same immutable revisions and path list for setup and comparison.
if [[ "${1:-}" == --plan ]]; then
  echo "$started" > "$RUNNER_TEMP/datum-started"
  printf 'base=%s\nhead=%s\nexact=%s\nreader=%s\n' "$BASE" "$HEAD" "$exact" "$reader" >> "$GITHUB_OUTPUT"
  exit 0
fi
shown_base=$BASE shown_head=$HEAD
if [[ -s "$setup" && -s "$files" ]]; then
  # The example never fails the check, so no policy applies to it.
  FAIL_ON="" STL_DIR=""
  read -r BASE HEAD < <(python3 -I -c 'import json, sys
example = json.load(open(sys.argv[1]))["example"]
print(example["base"], example["head"])' "$setup")
fi
# In a pull request Git LFS uses the address of the target branch, or else the one that belongs to the remote.
# A setting in Git's own configuration comes first anyway.
if [[ -n "$target" ]] && ! git config --get lfs.url > /dev/null; then
  trusted=$BASE
  if git cat-file -e "$target^{commit}"; then trusted=$target; fi
  setting() {
    [[ -n "$(git ls-tree "$trusted" .lfsconfig)" ]] && git config --blob "$trusted:.lfsconfig" --get "$1"
  }
  if ! address=$(setting lfs.url || git config --get remote.origin.lfsurl || setting remote.origin.lfsurl); then
    address=$(git remote get-url origin || echo "${GITHUB_SERVER_URL:-https://github.com}/$GITHUB_REPOSITORY")
    if [[ "$address" =~ ^https?:// ]]; then
      address=${address%/}
      address=${address%.git}.git/info/lfs
    fi
  fi
  n=${GIT_CONFIG_COUNT:-0}
  export "GIT_CONFIG_KEY_$n=lfs.url" "GIT_CONFIG_VALUE_$n=$address" GIT_CONFIG_COUNT=$((n + 1))
fi
mkdir -p "$JSON_DIR"
: > "$JSON_META"
record_json() {
  printf '%s\0%s\0%s\0%s\0%s\0%s\0' "$1" "$2" "$3" "$4" "$5" "${6:-}" >> "$JSON_META"
}

# Set limit to the seconds that are left, but at most $1.
set_limit() {
  limit=$(( started + TIME_LIMIT - $(date +%s) ))
  if (( limit > ${1:-limit} )); then limit=$1; fi
}
child=""
trap 'if [[ -n "$child" ]]; then kill "$child"; fi; exit 130' INT TERM HUP
# Run a command and what it starts for at most $limit seconds. 124 means that the time ran out.
# It runs in the background because bash handles a signal only after a command in the foreground.
within_limit() {
  if (( limit < 1 )); then return 124; fi
  if command -v timeout > /dev/null; then timeout "$limit" "$@" & else "$@" & fi # macOS may not have it
  child=$!
  wait "$child"
}
SITE="$(cd "$SCRIPT_DIR/../../../site" && pwd)"
reader_ready=false
codes=() reprints=() prints=""
# Compare file number $1 within the limit.
compare() {
  local old=${olds[$1]} new=${news[$1]} result="$JSON_DIR/$1" code=0
  : > "$result.md"
  if step_pair "$old" "$new"; then
    # The tool stops a little earlier by itself, to report the parts that are done.
    within_limit "$DATUM" git -time-limit "$((limit * 900))ms" -json-output "$result.json" -fail-on "$FAIL_ON" "$BASE" "$HEAD" "$old" "$new" > "$result.md" || code=$?
    reprints[$1]=$code
    if (( code < 2 )) && [[ -n "${STL_DIR:-}" ]]; then prints+=" $1"; fi
  else
    # Install from the Action's lockfile, outside the pull request's working tree.
    if [[ "$reader_ready" == false && -n "${GITHUB_ACTION_PATH:-}" ]]; then
      within_limit bash -c 'cd "$1" && npm ci --ignore-scripts --omit=dev --no-audit --no-fund' - "$SITE" || code=$?
      if (( code != 0 && code != 124 )); then code=2; fi # the other codes are answers of the comparison
      set_limit "$limit"
    fi
    if (( code == 0 )); then
      reader_ready=true
      within_limit node "$SITE/scripts/review.mjs" --git "$old" "$new" "$BASE" "$HEAD" "$result.json" > "$result.md" || code=$?
    fi
  fi
  codes[$1]=$code
}
# Look up the prints of file number $1 within the limit.
check_prints() {
  reprints[$1]=0
  within_limit "$DATUM" reprint -report "$JSON_DIR/$1.json" -stl "$STL_DIR" "$BASE" "$HEAD" "${olds[$1]}" "${news[$1]}" > "$JSON_DIR/$1.reprint" || reprints[$1]=$?
}
# Run $1 for each of the file numbers after it. A file gets half of the time that is left while others wait,
# so that a slow one cannot use it up. One that is stopped is not tried again: it had at least as much as is left.
in_turn() {
  local work=$1 waiting
  shift
  for ((waiting = $#; waiting > 0; waiting--)); do
    set_limit
    if (( waiting > 1 )); then limit=$((limit / 2)); fi
    "$work" "$1"
    shift
  done
}
# The size in bytes of a file in the head revision. Git LFS keeps a pointer that names the size.
size() {
  local bytes pointer
  bytes=$(git cat-file -s "$HEAD:$1" || echo 0) # not a file, which the comparison reports
  if (( bytes < 1024 )); then
    pointer=$(git cat-file blob "$HEAD:$1" | tr '\0' ' ')
    if [[ "$pointer" =~ ^version\ https://git-lfs\..*size\ ([0-9]+)$ ]]; then bytes=${BASH_REMATCH[1]}; fi
  fi
  echo "$bytes"
}
# The tools can print a file name in an error, and a line that starts with :: is a command to GitHub.
token=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
echo "::stop-commands::$token" >&2
# Small files come first. The prints get the time that is left when every file was compared: loading them from
# a slow Git LFS store must not stop a comparison.
small_first() {
  local i
  for ((i = 0; i < ${#statuses[@]}; i++)); do
    if [[ "${statuses[$i]}" =~ ^($1)$ ]]; then echo "$(size "${news[$i]}") $i"; fi
  done | sort -k1,1n -k2,2n | cut -d' ' -f2
}
in_turn compare $(small_first '[^ADR].*|R.+') # not quoted: these are lists of numbers
in_turn compare $(small_first R) # paired by select_files.py, so they must not take time from the others
in_turn check_prints $prints
printf '\n::%s::\n' "$token" >&2

# Show a file name as literal text on one line, whatever it contains.
name() {
  printf '`%s`' "${1//[[:cntrl:]\`]/ }"
}
{
  if [[ -s "$setup" ]]; then echo "## Detailed report of the example"; else echo "## Detailed report"; fi
  echo
  echo "Compared \`${BASE:0:10}\` → \`${HEAD:0:10}\`"
  echo
} > "$OUT"
n=${#statuses[@]}
failed=false
late=() # the limit, when a file, a part or a print check ran out of time
policy=${FAIL_ON//[,[:space:]]/}
# The check fails when a comparison is missing. A pair made by select_files.py is a guess, and without it the
# files were only listed as deleted and added, so it fails the check only when a policy had to be checked.
incomplete() {
  if [[ "$status" != R || -n "$policy" ]]; then failed=true; fi
}
# Whether a part ran out of time. A name in the JSON cannot hold this text unescaped.
timed_out() {
  grep -Eq '"timed_out": ?true' "$1"
}
for ((i = 0; i < ${#statuses[@]}; i++)); do
  status=${statuses[$i]} old=${olds[$i]} new=${news[$i]}
  case "$status" in
    A)
      echo "- Added $(name "$old")" >> "$OUT"
      record_json "$status" "" "$old" "" "added"
      continue ;;
    D)
      echo "- Deleted $(name "$old")" >> "$OUT"
      record_json "$status" "$old" "" "" "deleted"
      continue ;;
  esac
  code=${codes[$i]}
  # An example that did not work, or not in time, is not shown.
  if [[ -s "$setup" ]] && { (( code != 0 )) || timed_out "$JSON_DIR/$i.json"; }; then continue; fi
  echo >> "$OUT"
  json_file="$JSON_DIR/$i.json"
  if (( code == 124 )) || { (( code < 2 )) && timed_out "$json_file"; }; then late=("$TIME_LIMIT"); fi
  result_state=analyzed
  reason=""
  if (( code != 124 && code != 65 )); then cat "$JSON_DIR/$i.md" >> "$OUT"; fi
  if (( code == 1 )); then
    failed=true
    result_state=review_required
    echo "**Review required.** This revision matches the configured failure policy." >> "$OUT"
  elif (( code == 65 )); then
    # Datum does not read such a file. That is no fault of the pull request, unless a policy had to be checked.
    if [[ -n "$policy" ]]; then failed=true; fi
    result_state=unsupported
    reason=$(< "$JSON_DIR/$i.md")
    json_file=""
    echo "**Not compared:** $(name "$new"). $reason" >> "$OUT"
  elif (( code != 0 )); then
    incomplete
    result_state=comparison_failed
    if [[ "$status" == R ]]; then
      result_state=not_compared
      reason="the comparison failed"
    fi
    if (( code == 124 )); then
      reason="ran out of time"
      echo "**Not compared.** The time ran out before $(name "$new") was finished." >> "$OUT"
    else
      echo "**Comparison failed** for $(name "$new"). See the job log." >> "$OUT"
    fi
    json_file=""
  fi
  if [[ -n "${STL_DIR:-}" ]] && step_pair "$old" "$new"; then
    echo >> "$OUT"
    code=${reprints[$i]}
    if (( code == 0 )); then
      cat "$JSON_DIR/$i.reprint" >> "$OUT"
    elif (( code == 124 )); then
      late=("$TIME_LIMIT")
      echo "**Reprint check not finished.** It ran out of time." >> "$OUT"
    else
      incomplete
      echo "**Reprint check failed.** See the job log." >> "$OUT"
    fi
  fi
  record_json "$status" "$old" "$new" "$json_file" "$result_state" "$reason"
done
cat "$notes" >> "$OUT"
if [[ -s "$setup" ]]; then
  if [[ ! -s "$JSON_META" ]] || ! python3 -I "$SCRIPT_DIR/aggregate.py" "$BASE" "$HEAD" "$JSON_META" "$JSON_DIR" "$example"; then
    : > "$OUT"
  fi
  # The report of this pull request itself has no files.
  n=0
  : > "$JSON_META"
fi
python3 -I "$SCRIPT_DIR/aggregate.py" "$shown_base" "$shown_head" "$JSON_META" "$JSON_DIR" "$RUNNER_TEMP/datum-report.json" ${late[@]+"${late[@]}"}
if (( ${#late[@]} )); then
  echo "::warning::The time limit of $TIME_LIMIT seconds was not enough. For more time, raise timeout-minutes and set DATUM_TIME_LIMIT in the workflow." >&2
fi
# The summary starts like the comment, which GitHub does not let a pull request from a fork post.
table="$RUNNER_TEMP/datum-table.md"
until REPORT_FAILED=$failed python3 -I "$SCRIPT_DIR/render_comment.py" --summary > "$table"; do
  if [[ ! -s "$example" ]]; then
    echo "::warning::Could not format the table of changes. The job summary has the detailed report only." >&2
    : > "$table"
    break
  fi
  # Try again without the example. The numbers of files stay, also in the comment.
  : > "$example"
  : > "$OUT"
done
{
  cat "$table"
  echo
  # GitHub drops a summary of more than 1 MiB. What comes before the report is always below 110 kB.
  if (( $(wc -c < "$OUT") > 900000 )); then
    head -c 900000 "$OUT" | LC_ALL=C sed '$d' # the last line is cut
    printf '\n**The rest of this report is too long to show here.** The JSON file under Artifacts on this page has everything.\n'
  else
    cat "$OUT"
  fi
} >> "$GITHUB_STEP_SUMMARY"
echo "changed-files=$n" >> "$GITHUB_OUTPUT"
echo "failed=$failed" >> "$GITHUB_OUTPUT"
echo "json-report=$RUNNER_TEMP/datum-report.json" >> "$GITHUB_OUTPUT"
