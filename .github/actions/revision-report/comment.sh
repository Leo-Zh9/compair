#!/usr/bin/env bash
set -euo pipefail
# Only update our own report. A quoted marker in a reviewer's comment is unrelated.
mark='<!-- compair-revision-report -->'
# Comments from before the rename have this mark, and name their run with datum-run.
earlier='<!-- datum-revision-report -->'
case "$COMMENT_DETAIL" in
  brief|standard|full) ;;
  *) echo "::warning::Unknown comment-detail. Using standard."; export COMMENT_DETAIL=standard ;;
esac
if ! body=$(python3 -I "$(dirname "$0")/render_comment.py"); then
  echo "::warning::Could not format the CAD review. See the job summary."
  exit 0
fi
# Which run wrote the comment. Runs of one pull request can overlap.
ours=${GITHUB_RUN_ATTEMPT:-1}
body="$mark"$'\n'"<!-- compair-run $GITHUB_RUN_ID.$ours -->"$'\n'"${body#"$mark"$'\n'}"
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
kept=${COMPAIR_COMMENT_KEPT:-$RUNNER_TEMP/compair-comment}
own="" written=""
if [[ -s "$kept" ]]; then read -r own written < "$kept"; fi
answer='"\(.id) \(.updated_at)"'
# A call about one comment. When it was deleted, the next attempt writes a new one.
call() {
  gh api "$@" > "$kept.new" 2> "$kept.error" && return
  cat "$kept.error" >&2
  if grep -q 'HTTP 404' "$kept.error"; then rm -f "$kept"; own=""; fi
  return 1
}
# One attempt. It fails when a call to GitHub did, which is worth another one.
send() {
  local id=$own ids current found
  if [[ -z "$id" ]]; then
    ids=$(gh api "$comments" --paginate --jq ".[] | select(.user.login == \"${slug}[bot]\" and (.body | startswith(\"$mark\") or startswith(\"$earlier\"))) | .id") || return 1
    id=${ids%%$'\n'*}
  fi
  # An earlier run may finish after another push or after the PR closed.
  current=$(gh api "repos/$REPO/pulls/$PR" --jq 'select(.state == "open") | .head.sha') || return 1
  # It then only finishes a comment that it wrote itself.
  if [[ "$current" != "$REPORT_HEAD" && -z "$own" ]]; then return 0; fi
  if [[ -n "$id" ]]; then
    call "repos/$REPO/issues/comments/$id" --jq '"\(.updated_at)\n\(.body)"' || return 1
    found=$(<"$kept.new")
    # Never over the comment of a newer run. A comment without this line is from an earlier version.
    if [[ "$found" =~ $'\n'("$mark"|"$earlier")$'\n'"<!-- "(compair|datum)"-run "([0-9]+)\.([0-9]+)" -->" ]]; then
      if (( BASH_REMATCH[3] > GITHUB_RUN_ID || BASH_REMATCH[3] == GITHUB_RUN_ID && BASH_REMATCH[4] > ours )); then return 0; fi
    fi
    # After a push, only while no other run wrote to it since.
    if [[ "$current" != "$REPORT_HEAD" && "${found%%$'\n'*}" != "$written" ]]; then return 0; fi
    call -X PATCH "repos/$REPO/issues/comments/$id" -f body="$body" --jq "$answer" || return 1
  elif [[ "$CHANGED_FILES" != 0 || -s "$RUNNER_TEMP/compair-setup.json" ]]; then
    # Never retried: a call that reports an error may still have made the comment.
    gh api -X POST "$comments" -f body="$body" --jq "$answer" > "$kept.new" || { fallback; return 0; }
  else
    return 0
  fi
  mv "$kept.new" "$kept"
}
# Nothing writes after the comment step, so it waits out a longer fault than the updates during the review do.
waits="1 2"
if [[ -z "${COMPAIR_COMMENT_KEPT:-}" ]]; then waits="1 2 10 20"; fi
for wait in $waits last; do
  if send; then exit 0; fi
  if [[ $wait != last ]]; then sleep "$wait"; fi
done
fallback
