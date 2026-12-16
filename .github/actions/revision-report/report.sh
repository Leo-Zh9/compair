#!/usr/bin/env bash
# Compares every changed CAD file between BASE and HEAD and writes one Markdown report.
set -euo pipefail
OUT="$RUNNER_TEMP/datum-report.md"
git fetch -q --no-tags origin "$BASE" "$HEAD" 2>/dev/null || true
read -r -a specs <<< "$PATHS"
# -M follows renames (Voron-style r1.step -> r2.step).
mapfile -t lines < <(git diff --name-status -M "$BASE" "$HEAD" -- "${specs[@]}")
{
  echo "<!-- datum-revision-report -->"
  echo "# CAD revision report"
  echo
  echo "Compared \`${BASE:0:10}\` → \`${HEAD:0:10}\` with [datum](https://github.com/Leo-Zh9/datum)."
  echo
} > "$OUT"
n=0
failed=false
for line in "${lines[@]}"; do
  IFS=$'\t' read -r status a b <<< "$line"
  case "$status" in
    A) echo "- added \`$a\`" >> "$OUT"; continue ;;
    D) echo "- deleted \`$a\`" >> "$OUT"; continue ;;
    R*) old="$a"; new="$b" ;;
    *) old="$a"; new="$a" ;;
  esac
  n=$((n + 1))
  echo >> "$OUT"
  if "$DATUM" git "$BASE" "$HEAD" "$old" "$new" > "$RUNNER_TEMP/one.md" 2> "$RUNNER_TEMP/one.err"; then
    cat "$RUNNER_TEMP/one.md" >> "$OUT"
    if [ -n "${STL_DIR:-}" ]; then
      echo >> "$OUT"
      "$DATUM" reprint -stl "$STL_DIR" "$BASE" "$HEAD" "$old" "$new" >> "$OUT" 2>> "$RUNNER_TEMP/one.err" || echo "Reprint list failed: \`$(tail -1 "$RUNNER_TEMP/one.err")\`" >> "$OUT"
    fi
    if [ -n "$FAIL_ON" ]; then
      "$DATUM" git -format json "$BASE" "$HEAD" "$old" "$new" > "$RUNNER_TEMP/one.json"
      python3 - "$FAIL_ON" "$RUNNER_TEMP/one.json" <<'PY' || failed=true
import json, sys
cats = {c.strip() for c in sys.argv[1].split(",") if c.strip()}
counts = json.load(open(sys.argv[2])).get("counts", {})
sys.exit(1 if any(counts.get(c, 0) for c in cats) else 0)
PY
    fi
  else
    echo "## $new" >> "$OUT"
    echo >> "$OUT"
    echo "Could not compare this file: \`$(tail -1 "$RUNNER_TEMP/one.err")\`" >> "$OUT"
  fi
done
if [ "$n" = 0 ] && [ "${#lines[@]}" = 0 ]; then
  echo "No CAD files changed." >> "$OUT"
fi
cat "$OUT" >> "$GITHUB_STEP_SUMMARY"
echo "changed-files=$n" >> "$GITHUB_OUTPUT"
echo "failed=$failed" >> "$GITHUB_OUTPUT"
