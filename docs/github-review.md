# CAD review on GitHub

[See the live review](https://github.com/Leo-Zh9/compair/pull/440#issuecomment-8148359895) · [Copy the workflow](../README.md#on-pull-requests) · [Supported formats](formats.md)

The [CAD review run](https://github.com/Leo-Zh9/compair/actions/runs/52282904886) on PR #440 reports three changes in an instrument enclosure: the shell surface area changed from 40,756.46 to 40,532.46 mm², a cable guide was added (quantity 0 to 1), and the mounting carrier moved 14 mm.

## Preview a pull request

Open [Files and versions](https://compair-cad.vercel.app/studio/?files=1), choose **Pull request**, and paste a public GitHub PR link. Studio lists supported modified or renamed pairs from the first 300 changed files. Additions and deletions stay in GitHub’s **Files changed** tab. Studio downloads only the selected pair and reads STL, OBJ and BREP in millimetres.

A shared preview pins the files and commits. For lists longer than three pairs, the link includes only the selected pair. Open the PR again to retrieve the current list. Links posted by the Action open the pairs included in the link.

The drawing and robot viewer lists every pair of a pull request opened there. In a longer list in Studio, open a URDF or DXF pair in a new tab to keep the full list available.

**Recent** in **Files & versions** keeps up to 12 comparisons in your browser. Public reviews reopen at the saved commits. Local entries keep file names for reference and ask you to select the files again.

Choose **🔗 Preview in browser** to compare the revisions. It opens on one of the changes, or on the whole model when there are many. Switch files above the model. When several previews are available, select a filename in the table to open its comparison. The commit links under the filename in the viewer open the original and revised files on GitHub. Single-file, renamed and unpreviewed entries keep their source links. Below the filename, **before** opens the old revision on GitHub, at the commit that was compared. The filename opens the new one, or **after** does when the filename opens a preview. The line below the table names both commits. Use **Copy link** to share the current view or **Full GitHub report** to see exact STEP results.

Select a row or part to inspect it. Select it again, choose **Clear**, click empty space or press **Esc** to return to the visible assembly. Hidden parts and review decisions stay in place.

Large comparisons group shape and property edits, placements, and part counts. **Needs verification** separates uncertain matches from confirmed changes. **File details** contains metadata and assembly hierarchy edits. The report retains individual records for each placement and definition.

The Action’s main preview includes up to three successfully compared public GitHub.com pairs that fit in the link, starting with files whose shape changed. When there are several previews, the filename of each compared file in the table opens a link with only its own pair, so it does not depend on the main link. A file whose own link would be longer than 1,800 characters keeps only its GitHub source links. The link fragment carries the repository, commit IDs, paths, settings, run and PR numbers. When files are left out, it also carries how many there are, and the page says so. The browser fetches only the selected pair from GitHub without credentials, also when a revision is in Git LFS. There is no model upload or preview server. The preview uses sampled geometry, so the exact STEP report can differ.

Private repositories use **Compare local files** instead. In the comment, open the filename and **before**, choose **Download raw file** on both pages, and drop the files on the compare page. This needs only your own access to the repository, and works for files in Git LFS. If GitHub cannot provide a file in Git LFS or the revisions are no longer public, download both files with your own access. File additions and deletions have one revision and appear in the report.

## Choose what appears on the pull request

On the [homepage](https://compair-cad.vercel.app/), open **GitHub setup** and choose a comment style. Add the downloaded file as `.github/workflows/cad-review.yml` in a pull request. The first comment [appears there](#the-first-comment). You can also edit the Action’s `with` section directly.

| Style | Input | Pull request |
| --- | --- | --- |
| Off | `comment: "false"` | Job summary and JSON only. Remove `pull-requests: write`. |
| Brief | `comment-detail: brief` | Counts, warnings, revision and report link |
| Standard (default) | `comment-detail: standard` | One table with up to 12 rows. Every changed file gets a row before any gets a second one, with shapes, positions and quantities before names and colours. Several renamed parts of one file are one row. When more changed, equal rows are joined and a line below counts what is left out, by kind. |
| Full | `comment-detail: full` | One table across all files, up to the comment size limit. |

Before and after values use the same units within each row. Values from a file keep every digit that changed. Values computed from a shape, such as positions, areas and volumes, have at most three decimals. Positions leave out trailing zeros. In every other row both sides have the same number of decimals. Bold numbers mark changed dimensions. Box dimensions use millimetres and `x` separators. XYZ positions use commas. Peak sampled difference measures the distance between revisions, so it appears beside the measurement name.

Each posted mode shows comparison failures, policy matches and inconclusive counts. An added or removed part is one row, with its quantity before and after. When one placement does not explain the whole difference in quantity, the placements and the quantity have their own rows. The JSON has a record for the part, for each placement and for the quantity. Open the workflow run for the job summary and JSON artifact. GitHub retains the artifact for 14 days.

### The first comment

A pull request that adds or changes the review workflow, and no file to review, gets an answer about the repository: how many files can be reviewed, by format, and how many CAD files cannot be read, such as SolidWorks parts. Below that is a real example, the review of an earlier commit that modified such files. Among the last five it is the latest one that shows a change, if the time and 100 MB from Git LFS are enough to find it. The example shows at most three files, is marked as an example and names its commit. The numbers follow the `paths` input. `fail-on` and `stl-dir` do not apply to the example, and one that cannot be compared or runs out of time is left out.

The workflow has to list its own path under `on.pull_request.paths`, as the supplied one does. When the same pull request later changes a CAD file, the review replaces this comment. In the JSON such a run has no files. Without permission to comment, the answer is in the job summary.

### What to print again

When STL, 3MF or OBJ files changed, the comment and the job summary start with a list by file name that you can paste into release notes. It needs no setting. **Brief** shows only the numbers.

- **Print again.** The shape changed, or bodies in the file came or went.
- **May have changed, check before printing.** No change was found, but the files are not proven to hold the same shape. The comparison measures samples and has a threshold, so it can miss a small hole in a thin sheet. Files that were not compared, inconclusive results and parts that moved or turned are here too.
- **Not compared, the run was stopped.** The review ended before these files.
- **New** and **Removed.** Files that this pull request adds or deletes.
- **Same shape.** Both files have the same bodies with exactly the same triangles. Every triangle is compared, none is sampled. In a 3MF everything else has to be equal as well, apart from dates and preview pictures. It includes files that were only renamed or moved to another folder.

A part that you save again from the same CAD program with the same settings normally lands in **Same shape**. After a round trip through another program, or through a slicer, it lands in **May have changed**, because the numbers are rounded differently or the settings differ.

Print settings such as colour or compensation are not compared. A 3MF in which only these changed lands in **May have changed**, without saying what is different.

All files are named, or a number says how many more there are. A long list of **Removed** or **Same shape** is only a number.

### The job summary

The summary of the workflow run starts with the Standard table and the preview link, whichever comment style you choose. The detailed report of every file follows below it. Nothing has to be posted for this, so it is also there for pull requests from forks, for workflows that may not comment and for runs without a pull request.

- **Forks.** The preview link opens for a public repository. GitHub serves the files of a fork's pull request through the repository that receives it.
- **Runs without a pull request.** The summary has no preview link, because the preview page needs a pull request number. File names link to the files on GitHub.
- **Names.** File names, part names and properties appear as plain text. They cannot add links, images or table cells.
- **Long reports.** GitHub shows at most 1 MiB. The detailed report is cut before that and says so. The JSON artifact has everything.

The Action compares the PR head with the commit where its branch left the target branch, including detected renames. This needs `fetch-depth: 0`. Set `base` to compare with another commit instead. It lists added and deleted files separately. STEP pairs use the exact pipeline. Other supported comparisons use Node. Each run installs only the tools it needs. GitHub runs the check on a runner. The browser viewer requires both original files.

## Keep builds independent

The supplied workflow skips drafts, starts when a matching PR is ready for review and cancels superseded runs per PR. It gives a job an hour, installation included, and a review 55 minutes of it, so that the report is there before GitHub stops the job. The review itself has no time limit unless you set one ([more time](#give-a-review-more-time)). In a private repository, runs use your Actions minutes. Lower both numbers to cap them.

Leave the workflow out of required status checks and deployment dependencies. GitHub can leave path-filtered required checks pending. Of the results of a review, only `fail-on` turns the check red: when a change or an added or deleted file matches, or when something could not be compared and the policy could not be checked. A print check that was not finished never does. Without `fail-on` the check is green, and the comment says at the top how many files were not compared. A job that reaches `timeout-minutes` goes red whatever it found and leaves no job summary and no JSON report, so set `time-limit` below it. None of this prevents merging when the workflow is optional.

Keep the `concurrency` block of the workflow. It cancels the older run when a newer one starts, so that they do not write the comment side by side. A run also leaves the comment of a newer run as it is, so to repeat a review, re-run the newest run. Workflows that pin an older commit than `5fca067` do not check this. The check cannot be complete: GitHub has no way to update a comment only if it is unchanged. An older run that writes at the same moment as a newer one can still win, and two runs that find no comment can each post one.

On pull requests from the same repository, the comment appears with the first finished file and says how far the review is, such as **2 of 7 files compared**. Further files update the same comment, at most every 20 seconds. A newer push starts it again, and a run that is stopped or fails says which files were not compared. The comment can stay unfinished, such as at **2 of 7 files compared**, when nothing is left to write it: GitHub killed the job at `timeout-minutes`, the runner was lost, or GitHub did not accept the comment after several attempts. Workflows that pin `5fae875` or an older commit post the comment once, at the end. The Action checks the current PR head before posting. On forks and read-only workflows, read the [job summary](#the-job-summary) instead. Check the commit in the comment before relying on it. If all matching files disappear from the diff, or a run ends before it has selected the files, the earlier comment can stay in place.

### Files that cannot be read

A file can be sound and still be outside the [supported formats](formats.md), such as a robot description with Xacro macros or a GLB with an animation. The comment and the job summary list it as **Not compared** with the reason and count it at the top. It is never counted as unchanged. In the JSON its `state` is `unsupported`, with the same `reason`. To leave such files out, use the `paths` input. A file that fails for another cause, such as damage or a Git LFS quota, has one line about it where the reader or Git gave one, and the job log has more.

### When something takes too long

- **One part.** While others wait, its shape check gets a quarter of the time that is left for the file. When that is not enough, it is reported as inconclusive, and the report says that its shape check ran out of time. The other parts get their normal result. The list of parts to reprint names it as not known. An inconclusive part does not fail the check unless `fail-on` contains `geometry_inconclusive`.
- **One file.** Its comparison ends after 30 minutes for a pair of STEP files and after 10 minutes for the other formats. The report names it as not compared, with the reason. The same happens to a file that needs too much memory, and to one that brings the changes in all files together above 50,000. A file that takes more than 3 minutes is put aside while others wait, and tried again after them. With a short limit for the whole review it gets half of the time that is left instead, and no second try.
- **Many files.** They are compared from the smallest to the largest, and pairs that the Action found itself come last. Meshes, drawings and robot files run side by side, as many as the runner has processors and memory for. A pair of STEP files has the runner for itself.

A part that finishes in time gets the same result on a slow runner as on a fast one. Which parts finish can differ between runs.

### Give a review more time

A review has no time limit of its own. The limits for [one part and one file](#when-something-takes-too-long) stay, and `timeout-minutes` ends the whole job. A job that reaches it goes red and leaves no job summary and no JSON report. The comment then shows the files that were compared and names the ones that were not, unless GitHub kills the job before that is written. A workflow from an earlier version allows five minutes. Give it an hour:

```yaml
    timeout-minutes: 60
```

Also set `time-limit`, which is recommended. The review then ends by itself before GitHub stops the job, reports what it compared and stays green without `fail-on`:

```yaml
        with:
          time-limit: 3300
```

`time-limit` is an input of the Action, so it goes under `with:`, beside `paths`. Under `env:` it does nothing. It is a number of seconds for the whole review. Leave at least 80 seconds, better five minutes, between it and the job limit for the installation and the report. 0, the default, means no limit. When the time was not enough, the comment and the job summary say so near the top, also when the check is green.

The current supplied workflow pins `a1bb0ac`. Workflows that still pin `5fae875` end a review after 220 seconds without this input and post the comment only at the end. Workflows that still pin the earlier `4b6ad50` commit must use the `DATUM_TIME_LIMIT` environment variable instead: that version ignores the input, and GitHub warns about it. The variable still works in newer commits when the input is empty. On `main` it is called `COMPAIR_TIME_LIMIT`, and the earlier name is still read when that one is unset:

```yaml
    timeout-minutes: 60
    env:
      DATUM_TIME_LIMIT: 3300
```

## Custom author

By default GitHub posts as `github-actions[bot]`. To use a distinct name and logo, install a GitHub App you own. Existing comments keep their original author. After switching identities the new app posts its own comment and updates it on later pushes.

1. [Register a private GitHub App](https://github.com/settings/apps/new?name=Compair%20CAD%20Review&description=Review%20CAD%20changes%20on%20pull%20requests.&url=https%3A%2F%2Fcompair-cad.vercel.app%2F&public=false&webhook_active=false&pull_requests=write). Choose an available name. Leave webhooks off. Grant **Pull requests** read and write access. GitHub includes read-only metadata access.
2. Upload a square logo in the app settings. Install the app on the target repository only.
3. Under repository **Settings → Secrets and variables → Actions**, store the PEM private key as the secret `COMPAIR_APP_PRIVATE_KEY`. Save the app's Client ID as the variable `COMPAIR_APP_CLIENT_ID` after the key is in place. Never commit the key.
4. Copy the **Authenticate the review app** step and the `app-slug` and `github-token` inputs from [the workflow of this repository](../.github/workflows/cad-report.yml). The official GitHub action creates a short-lived installation token scoped to the current repository and revokes it at job completion.
5. Run a same-repository pull request review. The app slug determines the author. Remove the Client ID variable to return to the default author.

Keep the app key out of fork jobs. Use a trusted, pinned Action and avoid running PR scripts with access to secrets. The default workflow uses the built-in token when the app is unconfigured.

## Tune the comparison

- Use workflow `paths` to decide when GitHub starts a job. Use the Action’s `paths` input to restrict which files it inspects. It accepts Git pathspecs, one per line or separated by spaces. A line with spaces is read both as one path and as several, so `CAD files/` also selects a folder named `CAD`. Write `?` for a space in an exclusion, as in `:!old?parts/*`. Files in other formats are skipped, and the job summary says how many. A value that matches no file gives a warning.

  ```yaml
          with:
            paths: |
              CAD files/
              fixtures/*.step
  ```

- A file that moved to another folder and was exported again is compared with the old one when it kept its name, although Git lists it as deleted and added. When several changed files have that name, their folders have to show which one became which. For files stored with Git LFS, an equal size also counts, except for STL. The comment shows both paths. A large move can need more than five minutes, so see [more time](#give-a-review-more-time). When there is no clear match, the files stay listed as deleted and added, and the job summary says why.
- Set `unit` (`mm`, `cm`, `m` or `in`) for unitless files and `surface-threshold` (0.001 to 100) for sampled comparisons. The defaults are millimetres and 0.15 mm. Another value fails the step with a message. STL and OBJ files carry no unit, and robot meshes are often drawn in metres. Read as millimetres, an edit of 60 mm is then 0.06 mm and stays below the threshold. When the surfaces of two meshes differ by less than the threshold and nothing else was found, the report says so and gives the size of the model as read. Exact STEP checks ignore the sampled threshold.
- Leave `fail-on` empty for advisory use. A value such as `geometry_modified,removed` fails the check for those change categories. A deleted CAD file counts as `removed` and an added one as `added`, except an exact copy of a file that did not change. A file that was moved and exported again, and could not be paired with the old one, is one deleted and one added file. A name that is not a category, or names without commas between them, fail the step with a message. The categories are `added`, `removed`, `geometry_modified`, `geometry_inconclusive`, `position_modified`, `hierarchy_changed`, `quantity_changed`, `property_changed`, `metadata_changed` and `unresolved_identity`. A difference in what was left out, such as a text in a drawing, or below the threshold is shown in the comment but matches no category. A successful run confirms the comparison completed. Engineering approval remains with the reviewer.

## Check prints against the STEP files

Many projects keep STL files for printing beside the STEP design. Set `stl-dir` to the folder that holds them:

```yaml
        with:
          stl-dir: prints
```

The summary lists candidate STL files for each changed or new STEP part. It sorts changed prints into matches, not proven, mirrored and not checked, and also lists unchanged prints to verify and prints whose size fits only the old revision.

- **When it runs.** Only for STEP files that the pull request modified or renamed. A pull request that changes nothing but STL files gets no print check.
- **Where it shows.** In the job summary. The comment only points to it.
- A candidate is within 2% of a part’s volume and 3% of its surface area. A changed candidate is also sampled against the revised STEP surface, One that is clearly different is left out, and a mirror image is listed as not matching. An unchanged one is listed by size only, and a moved hole or a mirrored part can keep both measurements. Use STL files in millimetres. Open the STL and revised STEP together in Compare files to inspect the surfaces before printing.

- **Time.** Prints are checked after every file was compared. A slow Git LFS store never stops a comparison.

When the folder holds no STL file in the new revision, when STL files cannot be read, or when the time runs out, the report says so. When the check of a file did not finish, the comment also names the file and the reason. None of this fails the check.

## The JSON report

Each changed file has an entry under `files` with its `state`:

| `state` | Meaning |
| --- | --- |
| `analyzed` | The files were compared. The result is in `report`. |
| `review_required` | The same, and a change matches `fail-on`. |
| `added`, `deleted` | There is only one revision. |
| `unsupported` | This kind of file cannot be read. `reason` says why. |
| `comparison_failed` | The comparison failed, or needed too much time or memory. `reason` says which, and why it failed where that is known. |
| `not_finished` | The run was stopped before this file. |

`reviewRequired` is `true` for an added or deleted file that `fail-on` matches. Its `state` stays `added` or `deleted`, and `basePath` or `headPath` is `null` for the revision that does not exist. Lists in a `report` are never `null`. `printCheck` is there when the check of the prints was not finished, and says why. `previewable` is `false` for a file above 100 MB, which the preview page does not open. `timeLimitSeconds` is there when the limit of the review was not enough. `fileStatus` is the letter from Git. `R` without a number is a pair that the Action found itself. `baseCommit` is the commit where the branch left its target.

## Replace a script of your own

These inputs take over what such a script usually does:

- `paths` selects the files.
- `unit` sets the unit of files that carry none.
- `fail-on` fails the check for the changes you name.
- `stl-dir` lists the prints that changed and the STL files that disagree with their STEP file.

Both can run side by side. The Action writes only its own comment, job summary and JSON artifact. Remove the script once both agree on your files.

## What changes when you update

For workflows that pin `dbc9f4d` or an older commit. Existing inputs, their defaults, outputs and permissions are the same, apart from the `time-limit` input and the renamed artifact and JSON file listed below.

- **The repository is called `compair` now.** Write `Leo-Zh9/compair@` and the commit after `uses:`. GitHub does not forward the earlier name there, and the job fails with `repository not found`.
- **The first comment.** List the path of the workflow itself under `on.pull_request.paths`, or the pull request that updates it gets no comment.
- **Time.** A review has no time limit of its own, and a job that reaches `timeout-minutes` goes red. Set both as the supplied workflow has them ([more time](#give-a-review-more-time)).
- **The check is green without `fail-on`,** also when a file could not be compared. The comment says so at the top. If you rely on a red check for that, set `fail-on`.
- **`fail-on`.** Some edits that were listed as `position_modified` are now `geometry_modified`, and a file with a single part now lists its move. If you name only one of the two, check whether you want both. A renamed joint of a robot is `metadata_changed` now, and no longer `removed` and `added`. A deleted file matches `removed` and an added file matches `added`, where before neither could fail the check.
- **Inputs are checked.** An unknown `fail-on` name, names without commas, and an unusable `unit` or `surface-threshold` fail the step. Before, the check stayed green.
- **`paths` with several lines.** Every line counts now. Before, only the first one did. Remove the lines that you do not want.
- **Scripts that read [the JSON](#the-json-report).** `baseCommit` is the commit where the branch left its target. The states `unsupported` and `not_finished` are new, and so are `reason`, `printCheck` and `timeLimitSeconds`. `changed-files` counts a moved file once and leaves out files that cannot be read. A newer commit had the state `not_compared`, which is `comparison_failed` now.
- **Git LFS.** The address of the LFS server comes from the target branch. Merge a new address in `.lfsconfig` before the files that need it.
- **glTF.** A file with an unknown extension is listed as **Not compared**. Export it without that extension.

From `ee09b75`, existing inputs, outputs and categories are the same. These inputs and file names changed:

- **New `time-limit` input.** Set the review limit under `with:` ([example](#give-a-review-more-time)). Without one, a review has no limit, where it had 220 seconds. The legacy `DATUM_TIME_LIMIT` variable still works when `time-limit` is empty.
- **Progress.** The comment appears with the first finished file and is updated while the review runs.
- **Artifact and JSON file names (breaking).** The uploaded artifact is renamed from `datum-cad-review-...` to `compair-cad-review-...`, and the JSON file from `$RUNNER_TEMP/datum-report.json` to `$RUNNER_TEMP/compair-report.json`. Callers that read `outputs.report-json` are unaffected.

Some results are different:

- **The table.** Every changed file has a row, and changed shapes come before names. Before, only three files had rows.
- **Drawings.** An outline with several edits is one `property_changed`. A drawing that moved as a whole is said once and matches no category, so `fail-on: property_changed` no longer stops it.
- **Robots.** A renamed joint is `metadata_changed`, and no longer `removed` and `added`.
- **3MF and older drawings.** Slicer projects and drawings in an older code page were not compared before. Now their changes count for `fail-on` too.
- **STEP files with rounded numbers.** A part that differs by no more than the rounding is `geometry_inconclusive`, and no longer `geometry_modified`.

## Remove the review

Delete `.github/workflows/cad-review.yml` from every branch that receives pull requests. GitHub runs the workflow from the merge of a pull request with its target branch.

- If you made the check required, first remove it from the branch protection rule or ruleset. Otherwise pull requests wait for a check that never starts.
- Earlier comments stay until you delete them.
- JSON reports expire 14 days after their run.
- If you set up a [custom author](#custom-author), also uninstall and delete the GitHub App, and delete the secret and the variable that your workflow reads, such as `COMPAIR_APP_PRIVATE_KEY` and `COMPAIR_APP_CLIENT_ID`.

## Proposed extensions

The current comment describes the entire pull request. A future comparison against the previous successful run could distinguish new findings from those already reviewed. That requires stable evidence across revisions, file hashes and matching settings. An absent finding alone cannot establish approval.

| Priority | Expansion | Review task it helps | Existing foundation | Boundary |
| --- | --- | --- | --- | --- |
| 1 | Follow-up reports on a pull request | Find what changed since the previous review | One comment and structured JSON reports | No automatic carry-over of acceptance |
| 2 | Release-to-release report | Summarize the engineering changes that ship | Explicit base/head inputs and JSON/Markdown output | A reusable workflow with the same report |
| 3 | Robot descriptions with their mesh revisions | Review physical properties and shape changes together | URDF property comparison and model readers | Resolve repository-local assets without executing raw Xacro |
| Later | One vendor export connector | Reduce repeated manual export work | Existing neutral-format readers | Pick a vendor from repeated customer requests |

The second can begin as a workflow example. The third needs dependency tracking and reliable mapping between links and mesh files, so it carries more implementation work.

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
