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
# The id of the comment that this run wrote, and when GitHub says that it did. A review writes several times.
kept=${DATUM_COMMENT_KEPT:-$RUNNER_TEMP/datum-comment}
own="" written=""
if [[ -s "$kept" ]]; then read -r own written < "$kept"; fi
answer='"\(.id) \(.updated_at)"'
# One attempt. It fails when a call to GitHub did, which is worth another one.
send() {
  local id=$own ids current now
  if [[ -z "$id" ]]; then
    ids=$(gh api "$comments" --paginate --jq ".[] | select(.user.login == \"${slug}[bot]\" and (.body | startswith(\"$mark\"))) | .id") || return 1
    id=${ids%%$'\n'*}
  fi
  # An earlier run may finish after another push or after the PR closed.
  current=$(gh api "repos/$REPO/pulls/$PR" --jq 'select(.state == "open") | .head.sha') || return 1
  if [[ "$current" != "$REPORT_HEAD" ]]; then
    # It only finishes a comment that it wrote itself, and only while no other run wrote to it since.
    [[ -n "$own" ]] || return 0
    now=$(gh api "repos/$REPO/issues/comments/$own" --jq .updated_at) || return 1
    [[ "$now" == "$written" ]] || return 0
  fi
  if [[ -n "$id" ]]; then
    if ! gh api -X PATCH "repos/$REPO/issues/comments/$id" -f body="$body" --jq "$answer" > "$kept.new" 2> "$kept.error"; then
      cat "$kept.error" >&2
      # The comment was deleted, so the next attempt writes a new one.
      if grep -q 'HTTP 404' "$kept.error"; then rm -f "$kept"; own=""; fi
      return 1
    fi
  elif [[ "$CHANGED_FILES" != 0 || -s "$RUNNER_TEMP/datum-setup.json" ]]; then
    # Never retried: a call that reports an error may still have made the comment.
    gh api -X POST "$comments" -f body="$body" --jq "$answer" > "$kept.new" || { fallback; return 0; }
  else
    return 0
  fi
  mv "$kept.new" "$kept"
}
for attempt in 1 2 3; do
  if send; then exit 0; fi
  if [[ $attempt != 3 ]]; then sleep "$attempt"; fi
done
fallback
