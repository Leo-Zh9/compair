# Plan a follow-up CAD report

A pull request still needs its ordinary report from the current merge base to
the current head (B → H). A second report could compare a reviewer-selected
previous head P to H and show only the changes since that point. A revert can
appear in P → H even when it disappears from B → H.

The local `followup.py` helper records a pin for the existing overall JSON and
validates an explicit selection of a previous pin. It does not run the second
comparison, change the Action, post a comment, copy decisions, or affect the
ordinary report or policy. No workflow calls it yet.

## Trusted caller

Run from the existing repository checkout in a same-repository
`pull_request` job, using the Action's trusted code and the actual event file.
The caller must provide the exact effective path selection, STL directory,
failure policy, unit, threshold, time limit and a SHA-256 identifying the
exact engine build it used. The helper cannot discover or attest to these
settings or the engine from the report alone. If the caller cannot establish
them, do not create a pin. A report that records a timeout limit must agree
with the declared limit; absence of that field does not prove a limit was used.
Do not run this helper on a fork, under a privileged
trigger, or with a selection sourced from changed PR files or comments.

For a completed ordinary report, invoke the helper with these explicit
values (the named variables here are supplied by the trusted caller):

```sh
python3 -I "$ACTION_SOURCE/.github/actions/revision-report/followup.py" record \
  --event="$GITHUB_EVENT_PATH" --report="$OVERALL_REPORT" \
  --engine-sha256="$ENGINE_SHA256" --paths="$PATHS" --unit="$COMPAIR_UNIT" \
  --threshold="$COMPAIR_THRESHOLD" --time-limit="$EFFECTIVE_TIME_LIMIT" \
  --stl-dir="$STL_DIR" --fail-on="$FAIL_ON" > "$LOCAL_PIN"
```

The resulting JSON records the repository ID/name, PR number, actual merge
base and head, settings/engine/scope pins, and SHA-256 of the exact overall
JSON bytes. Retain it alongside the original report in the same trusted
repository/reviewer boundary. This is a transport pin, not an authenticated
review receipt or the canonical normalized evidence digest.

After a reviewer explicitly selects a previous report and its matching pin,
the caller supplies the prior full commit SHA and both exact SHA-256 digests.
Use the same arguments as `record` with mode `plan`, and add:

```sh
--previous-head="$SELECTED_HEAD" \
--previous-report="$SELECTED_REPORT" \
--previous-report-sha256="$SELECTED_REPORT_SHA256" \
--previous-sidecar="$SELECTED_PIN" \
--previous-sidecar-sha256="$SELECTED_PIN_SHA256"
```

The helper checks the raw bytes and report identities against the pinned
selection, the actual event and repository, the unique Git merge base, and the
ancestry B → P → H using locally available commits. An unavailable pin,
changed base, non-ancestral rewrite, mismatched settings, shallow checkout or
invalid report produces no plan. The caller must acquire prior evidence
within its existing trusted boundary; the helper never fetches history or
downloads reports. It also does not authenticate a reviewer or prove that a
report was honestly produced. A valid plan is not proof of complete coverage
or geometric equivalence.

The output is a delta-only plan (or an explicitly labelled same-head plan),
with no approvals transferred. A future execution step will need a separate
engine plan and private temporary directory. It must preserve the ordinary
report, comments, and policy, and disclose any incomplete delta coverage.
