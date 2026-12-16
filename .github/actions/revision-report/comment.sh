#!/usr/bin/env bash
set -euo pipefail
# Only update our own report. A quoted marker in a reviewer's comment is unrelated.
mark='<!-- datum-revision-report -->'
body=$(python3 - "$BODY_FILE" <<'PY'
import pathlib, sys
text = pathlib.Path(sys.argv[1]).read_text(errors="replace")
if len(text.encode()) > 65000:
    text = text.encode()[:64900].decode(errors="ignore").rsplit("\n", 1)[0]
    text += "\n\nReport shortened. See the job summary."
print(text)
PY
)
comments="repos/$REPO/issues/$PR/comments"
fallback() {
  echo "::warning::Could not post the STEP review. See the job summary."
}
if ! ids=$(gh api "$comments" --paginate --jq ".[] | select(.user.login == \"github-actions[bot]\" and (.body | startswith(\"$mark\"))) | .id"); then
  fallback
  exit 0
fi
if [[ -n "$ids" ]]; then
  gh api -X PATCH "repos/$REPO/issues/comments/${ids%%$'\n'*}" -f body="$body" >/dev/null || fallback
elif [[ "$CHANGED_FILES" != 0 ]]; then
  gh api -X POST "$comments" -f body="$body" >/dev/null || fallback
fi
