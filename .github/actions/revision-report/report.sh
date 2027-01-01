#!/usr/bin/env bash
set -euo pipefail
# The scripts run with -I, and the STEP tools without the variables that Python reads.
unset "${!PYTHON@}"
SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
# The formats that can be read. Keep the default of the paths input in action.yml the same, but without these:
# most SVG files in a repository are pictures, and a board has a Gerber file for each layer, so a review of them has to be asked for.
FORMATS="step stp iges igs brep fcstd stl obj ply 3mf gltf glb dae 3dm ifc urdf xacro sdf xml dxf svg lbrn2 lbrn kicad_pcb kicad_sch brd sch dwg gbr ger gtl gbl gts gbs gto gbo gtp gbp gko gm1 g1 g2 g3 g4 drl xln gds gdsii gds2"
# Seconds for the whole review, or 0 for no limit. The clock starts in the --plan step.
# Workflows from before the input time-limit set COMPAIR_TIME_LIMIT.
# The input comes first, then COMPAIR_TIME_LIMIT.
limit_name=COMPAIR_TIME_LIMIT
if [[ -n "${TIME_LIMIT:-}" ]]; then
  limit_name=time-limit
  export COMPAIR_TIME_LIMIT="$TIME_LIMIT"
fi
if [[ ! "${COMPAIR_TIME_LIMIT:-0}" =~ ^(0|[1-9][0-9]{0,5})$ ]]; then
  # On one line: GitHub reads a line that starts with :: as a command.
  echo "::error::$limit_name must be a whole number of seconds from 1 to 999999, without a unit, or 0 for no limit. It is '${COMPAIR_TIME_LIMIT//[[:cntrl:]]/ }'." >&2
  exit 1
fi
if [[ "${COMPAIR_PLANNED:-}" != true ]]; then
  date +%s > "$RUNNER_TEMP/compair-started"
  # An earlier use in the same job leaves its results and its comment.
  rm -rf "$RUNNER_TEMP/compair-json" "$RUNNER_TEMP/compair-comment"
fi
# The plan step of the Action does not get these inputs.
if [[ "${1:-}" != --plan ]]; then python3 -I "$SCRIPT_DIR/results.py" --check-inputs; fi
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
files="$RUNNER_TEMP/compair-files"
notes="$RUNNER_TEMP/compair-notes"
setup="$RUNNER_TEMP/compair-setup.json"
example="$RUNNER_TEMP/compair-example.json"
if [[ "${COMPAIR_PLANNED:-}" != true ]]; then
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
      if python3 -I "$SCRIPT_DIR/setup.py" "$FORMATS" "$BASE" "$HEAD" "${change:0:1}" "$setup" "$files" "${specs[@]}"; then
        : > "$notes"
      else
        echo "::warning::Could not describe the repository." >&2
      fi
    fi
  fi
fi
# Use the same immutable revisions and path list for setup and comparison.
if [[ "${1:-}" == --plan ]]; then
  exact=false
  reader=false
  # A rename has two paths. NUL separators also preserve spaces, tabs and non-ASCII names.
  while IFS= read -r -d '' status && IFS= read -r -d '' old; do
    new=$old
    if [[ "$status" == R* ]]; then IFS= read -r -d '' new; fi
    if [[ "$status" == D ]]; then continue; fi
    # The reader also says what is in an added file.
    if [[ "$status" != A ]] && step_pair "$old" "$new"; then exact=true; else reader=true; fi
  done < "$files"
  printf 'base=%s\nhead=%s\nexact=%s\nreader=%s\n' "$BASE" "$HEAD" "$exact" "$reader" >> "$GITHUB_OUTPUT"
  exit 0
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
export BASE HEAD
exec python3 -I "$SCRIPT_DIR/compare.py" --report
