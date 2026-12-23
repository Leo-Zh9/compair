#!/usr/bin/env bash
set -euo pipefail
# Only update our own report. A quoted marker in a reviewer's comment is unrelated.
mark='<!-- datum-revision-report -->'
case "$COMMENT_DETAIL" in
  brief|standard|full) ;;
  *) echo "::warning::Unknown comment-detail. Using standard."; export COMMENT_DETAIL=standard ;;
esac
if ! body=$(python3 -I "$(dirname "$0")/render_comment.py"); then
  echo "::warning::Could not format the CAD review. See the job summary."
  exit 0
fi
comments="repos/$REPO/issues/$PR/comments"
fallback() {
  echo "::warning::Could not post the CAD review. See the job summary."
}
slug=${APP_SLUG:-github-actions}
if [[ ! "$slug" =~ ^[a-zA-Z0-9-]+$ ]]; then
  echo "::warning::Invalid GitHub App slug. Skipping comment."
  exit 0
fi
if ! ids=$(gh api "$comments" --paginate --jq ".[] | select(.user.login == \"${slug}[bot]\" and (.body | startswith(\"$mark\"))) | .id"); then
  fallback
  exit 0
fi
# An earlier run may finish after another push or after the PR closed.
if ! current=$(gh api "repos/$REPO/pulls/$PR" --jq 'select(.state == "open") | .head.sha'); then
  fallback
  exit 0
fi
[[ "$current" == "$REPORT_HEAD" ]] || exit 0
if [[ -n "$ids" ]]; then
  gh api -X PATCH "repos/$REPO/issues/comments/${ids%%$'\n'*}" -f body="$body" >/dev/null || fallback
elif [[ "$CHANGED_FILES" != 0 || -s "$RUNNER_TEMP/datum-setup.json" ]]; then
  gh api -X POST "$comments" -f body="$body" >/dev/null || fallback
fi
