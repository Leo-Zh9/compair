# Progressive GitHub review (#172)

The comparison process already writes an attempt-specific report, then renames an atomic completion marker into place. The final collector reads those markers after the workers finish. In the meantime the current action has no progress comment. A missing marker means the file may still be running, not that the comparison failed.

`progress_snapshot.py` is a local trial of a separate progress record. It reads an intact NUL-framed plan and the selected attempt marker for each file. It reports counts and numbered entries only. Added and deleted files are unpaired; pending work, failed comparisons and analyzed results with coverage limits have distinct states. A bounded read budget and 2 MB per-report inspection cap leave additional or larger results uninspected rather than reporting them as failures. An explicit null change list is allowed because an unchanged native STEP report serializes its empty slice as null; other non-list values are invalid. The snapshot never issues a policy result, updates the final report or contacts GitHub. It is not wired into the current Action.

The header contains base and head commit strings supplied by the caller. Syntax checks do not establish that the plan and markers actually belong to that run. A retry may replace a marker between scans. A snapshot mixes observations made during one scan, is provisional, and must not be taken as proof of completion. Local file checks are defensive input handling, not an isolation boundary. Do not send this file directly to a privileged publisher.

## Before posting incremental comments

- Bind the plan and every progress record to a trusted base, head, workflow run and attempt. Same-SHA reruns also need freshness checks. A new push cancels the older run and starts a new progress sequence. A head check before a PATCH is not atomic; serialize writes and reconcile against the latest run.
- Leave the GitHub token out of every parser and comparison process. Use a separate trusted publisher with bounded, validated input; clearing a child environment on the same runner user is not isolation. Forks remain read-only. Never change the trigger to give a fork a write token.
- Post one bot-owned comment when the first comparison finishes. Coalesce updates at intervals of at least 20 seconds, except a bounded final reconciliation. Rate limits, permissions, deleted comments and API failures must not interrupt workers or change policy.
- Keep smallest-first scheduling (except deliberate rename pairing and resource limits). The supplied one-hour job has provider and per-part limits even when the internal whole-review limit is disabled. Preserve the legacy time-limit setting, and keep the actual timeout and not-compared guidance visible when a timeout occurred.
- On normal termination, post the verified final result. On interruption, report pending/uncompared files when possible, but a forced GitHub termination cannot guarantee a final write. Show the run identity and an explicit in-progress state so stale progress is not mistaken for a complete review. Forks continue to use job summaries.
- Test two successive runs including the same head, cancellation signals and hard kill, revoked/limited token, missing or malformed output, partial coverage, retry replacement, policy on/off, unsupported inputs, and comment-size and request-rate limits in a disposable repository before enabling any posting.

Run the local snapshot tests from `.github/actions/revision-report`:

```sh
python3 -m unittest test_progress_snapshot
```

These tests do not exercise network publication or concurrent/canceled GitHub jobs.
