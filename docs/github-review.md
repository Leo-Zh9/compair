# GitHub review direction

Datum helps engineers review changes to engineering files. The GitHub integration should put the evidence beside the code review and keep the browser focused on inspecting geometry.

This document separates the existing Action from proposed work. It does not announce a GitHub App or new bot commands.

## What works today

The composite Action reads the pull request's base and head revisions. It compares modified files and detected renames, lists additions and deletions, writes a job summary, and attaches a JSON report for 14 days. STEP pairs use the exact pipeline. Other supported formats use the shared Node comparison engine.

On same-repository pull requests, the Action creates or updates one comment authored by `github-actions[bot]`. Fork pull requests get the summary and artifact. A configured `fail-on` category can fail the check. The default is report-only.

The browser can return to a linked GitHub issue or pull request. View links preserve the selected change and camera, but recipients still need both original files. Browser decisions stay local and can be shared in exported reports.

## Recommended next step

Improve the existing comment before introducing an installed GitHub App.

1. Lead with the changes a reviewer must inspect. Group by changed file, show quantities and the largest relevant differences, then collapse detailed records.
2. Compare the report with the preceding successful run on the same pull request. Identify findings as new, still present or absent from the latest result. Reuse the comment so each push does not create a new message.
3. Link each file to its exact revisions and the workflow artifact. Carry the repository, revisions, file paths and selected finding into the viewer handoff. Explain when local files are needed.
4. State the check outcome clearly. “Comparison completed” describes a completed check. Manufacturing approval remains a reviewer decision.

Absence in a new report is not enough to carry an approval forward. Track the commit pair, file hashes, comparison settings and finding evidence. If a part match is ambiguous, require review. Old or cancelled runs must not overwrite the latest head's report.

## Example comment

> **CAD review · 2 files changed**
>
> `parts/bracket.step` — one reshaped part and two moved placements.
>
> `robot/arm.urdf` — elbow limit reduced from 1.57 to 1.2 rad.
>
> One new finding. One earlier finding is absent from this comparison.
>
> View source revisions · Open job summary · Download report

A screenshot can help when it shows the selected part clearly. Start with text evidence and links. Geometry previews need a deliberate decision about file size, licensing and who can access the artifact.

## Closely related expansions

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

Try the proposed comment with hardware and robotics teams already reviewing versioned files. Measure time to locate the affected part, review completion time, false alarms, repeated findings and setup failures. Ask reviewers whether the report changed a merge or build decision.

Proceed when follow-up reports reduce repeated inspection and the links lead reviewers to useful evidence. Public repositories demonstrate workflows, but do not establish willingness to pay or private-team adoption.

## GitHub references

- [Issue comment API](https://docs.github.com/en/rest/issues/comments) supports updating the existing report comment.
- [Check run API](https://docs.github.com/en/rest/checks/runs) describes richer checks and permissions. A composite Action can keep using its workflow status and summary first.
- [Reusing workflows](https://docs.github.com/en/actions/sharing-automations/reusing-workflows) supports release and repository-specific recipes.
- [GitHub Actions security](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions) covers token permissions and untrusted workflow input. Preserve the current fork boundary as the integration grows.
