# CAD review on GitHub

[See the live review](https://github.com/Leo-Zh9/datum/pull/6#issuecomment-7834389917) · [Copy the workflow](../README.md#github-action) · [Supported formats](formats.md)

The [first run](https://github.com/Leo-Zh9/datum/actions/runs/50253537196) on PR #6 found six changes in the robot arm. The [second run](https://github.com/Leo-Zh9/datum/actions/runs/50253632678) updated the same comment after a mounting hole was added. The 3.656 mm value measures the peak sampled surface difference. The hole diameter is 8 mm.

## Choose what appears on the pull request

In Datum, open **GitHub setup** and choose a comment style. Save the downloaded file as `.github/workflows/cad-review.yml` on your default branch. You can also edit the Action’s `with` section directly.

| Style | Input | Pull request |
| --- | --- | --- |
| Off | `comment: "false"` | Job summary and JSON only. Remove `pull-requests: write`. |
| Brief | `comment-detail: brief` | Counts, warnings, revision and report link |
| Standard (default) | `comment-detail: standard` | Up to three files with two highlights each |
| Full | `comment-detail: full` | Standard plus an expandable list of change records up to the comment size limit |

Each posted mode shows comparison failures, policy matches and inconclusive counts. Records can include both a definition and an instance of the same part. Open the workflow run for the job summary and JSON artifact. GitHub retains the artifact for 14 days.

The Action compares the PR base and head commits, including detected renames. It lists added and deleted files separately. STEP pairs use the exact pipeline. Other supported comparisons use Node. Each run installs only the tools it needs. GitHub runs the check on a runner. The browser viewer requires both original files.

## Keep builds independent

The supplied workflow skips drafts, starts when a matching PR is ready for review and cancels superseded runs per PR. The five-minute job limit includes setup. Increase it for larger assemblies. Running the check still consumes runner time.

Leave the workflow out of required status checks and deployment dependencies. GitHub can leave path-filtered required checks pending. A comparison error fails the check, and a timeout can leave no report. Neither prevents merging when the workflow is optional.

Same-repository PRs use one comment from `github-actions[bot]`. The Action checks the current PR head before posting. Forks and read-only workflows use the job summary and artifact. Check the commit in the comment before relying on it. If all matching files disappear from the diff or a run is cancelled, GitHub may leave the earlier comment in place.

## Tune the comparison

- Use workflow `paths` to decide when GitHub starts a job. Use the Action’s `paths` input to restrict which files it inspects. It accepts space-separated Git pathspecs.
- Set `unit` for unitless files and `surface-threshold` for sampled comparisons. The defaults are millimetres and 0.15 mm. Exact STEP checks ignore the sampled threshold.
- Leave `fail-on` empty for advisory use. A value such as `geometry_modified,removed` fails the check for those change categories. A successful run confirms the comparison completed. Engineering approval remains with the reviewer.

## Proposed extensions

The current comment describes the entire pull request. A future comparison against the previous successful run could distinguish new findings from those already reviewed. That requires stable evidence across revisions, file hashes and matching settings. An absent finding alone cannot establish approval.

| Priority | Expansion | Review task it helps | Existing foundation | Boundary |
| --- | --- | --- | --- | --- |
| 1 | Follow-up reports on a pull request | Find what changed since the previous review | One comment and structured JSON reports | No automatic carry-over of acceptance |
| 2 | Check released meshes against CAD | Catch a stale print export before a release | Exact `reprint` command and `stl-dir` Action input | Pair by evidence and expose uncertain matches |
| 3 | Release-to-release report | Summarize the engineering changes that ship | Explicit base/head inputs and JSON/Markdown output | A reusable workflow with the same report |
| 4 | Robot descriptions with their mesh revisions | Review physical properties and shape changes together | URDF property comparison and model readers | Resolve repository-local assets without executing raw Xacro |
| Later | One vendor export connector | Reduce repeated manual export work | Existing neutral-format readers | Pick a vendor from repeated customer requests |

The second option is largely a documentation and workflow improvement because the engine already exists. The third can begin as a workflow example. The fourth needs dependency tracking and reliable mapping between links and mesh files, so it carries more implementation work.

## Keep the interface small

Use one report, one geometry viewer and GitHub's existing review controls. GitHub already provides rerun controls. Add slash commands only if repeated use exposes a task those controls cannot handle.

A general chat bot, issue tracker, simulation platform, CAD editor, procurement system or broad PLM service would add separate workflows. Revisit them only if a recurring engineering-review task requires them.

A dedicated GitHub App may eventually simplify installation and permission management. It adds authentication, webhook processing, installation state and a service to operate. Measure Action setup friction before taking that on.

## Validation

Test the comment with hardware and robotics teams already reviewing versioned files. Measure time to locate the affected part, review completion time, false alarms, repeated findings and setup failures. Ask reviewers whether the report changed a merge or build decision.

Proceed when follow-up reports reduce repeated inspection and the links lead reviewers to useful evidence. Public repositories demonstrate workflows, but do not establish willingness to pay or private-team adoption.

## GitHub references

- [Workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) covers path filters, skipped checks and concurrency.
- [Issue comment API](https://docs.github.com/en/rest/issues/comments) supports updating the existing report comment.
- [Check run API](https://docs.github.com/en/rest/checks/runs) describes richer checks and permissions. A composite Action can keep using its workflow status and summary first.
- [Reusing workflows](https://docs.github.com/en/actions/sharing-automations/reusing-workflows) supports release and repository-specific recipes.
- [GitHub Actions security](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions) covers token permissions and untrusted workflow input. Preserve the current fork boundary as the integration grows.
