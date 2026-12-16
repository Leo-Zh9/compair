#!/usr/bin/env bash
# Keeps one report comment per pull request: updates it on later pushes instead of adding more.
set -euo pipefail
MARK="<!-- datum-revision-report -->"
body=$(head -c 65000 "$BODY_FILE")
id=$(gh api "repos/$REPO/issues/$PR/comments" --paginate --jq ".[] | select(.body | startswith(\"$MARK\")) | .id" | head -1)
if [ -n "$id" ]; then
  gh api -X PATCH "repos/$REPO/issues/comments/$id" -f body="$body" > /dev/null
else
  gh api -X POST "repos/$REPO/issues/$PR/comments" -f body="$body" > /dev/null || {
    # Pull requests from forks get a read-only token; the job summary still has the report.
    echo "Could not comment (read-only token?). The report is in the job summary."
  }
fi
