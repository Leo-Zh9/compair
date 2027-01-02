# Review pull requests on GitHub

[See a review](https://github.com/Leo-Zh9/compair/pull/440#issuecomment-8148359895) · [Copy the workflow](../README.md#on-pull-requests) · [Supported formats](formats.md)

This guide describes `main`. The workflow in the README uses the older commit `b3982fe`, which does not read FreeCAD, PLY, 3DM, IFC, SDF, MuJoCo, LightBurn, KiCad, Eagle, DWG, binary DXF, SVG, Gerber, drill or GDSII files.

To update a workflow, replace the commit after `Leo-Zh9/compair@` with the one in the [README](../README.md#on-pull-requests) and compare the rest of your workflow with it.

## Look at a pull request without the Action

Open [New comparison](https://compair3d.vercel.app/studio/?files=1), choose **Pull request** and paste the link of a public pull request. Studio lists the pairs of supported files among the first 300 changed files. Files that were only added or deleted have no pair and cannot be opened here. STL, OBJ, PLY and BREP files are read in millimetres.

## Read the comment

A table lists what changed, with the old and the new value. Lengths are in millimetres, unless the row names another unit, such as m for robots. Values computed from a shape, such as positions, areas and volumes, have at most three decimals. Bold numbers mark what changed. Files that were not compared and results that are not certain are named as well.

Under each filename, **before** and **after** open the old and the new file on GitHub. Below the table, **Full report** opens the run with the exact STEP results.

**🔗 Preview in browser** opens the files in Studio.

- To switch files, open the menu at the top and choose **Choose another file from this pull request…**. **All files** opens the list on GitHub.
- The list is grouped by kind of change, such as Reshaped, Moved or Added. **Shape inconclusive** and **Match inconclusive** are results that are not certain.
- Select a row or a part to see it. To go back, select it again, click empty space or press **Esc**.
- **Share**, then **Copy link**, gives a link to the current view.

The main link holds up to three files, those with a changed shape first. With several files, each filename in the table opens its own preview. The browser loads the files from GitHub. Studio samples surfaces, also for STEP, so its result can differ from the exact report.

In a private repository the comment has **Compare local files** instead. Open the filename and **before**, choose **Download raw file** on both pages and drop the files into Studio.

## Choose what appears on the pull request

On the [homepage](https://compair3d.vercel.app/), open **GitHub setup**, choose a style under **PR comment** and choose **Download file**. Add the file as `.github/workflows/cad-review.yml` in a pull request. Or edit the `with` section of your workflow.

| Style | Input | Pull request |
| --- | --- | --- |
| Off | `comment: "false"` | Job summary and JSON only. Remove `pull-requests: write`. |
| Brief | `comment-detail: brief` | Counts, warnings, the new commit and a link to the report |
| Standard (default) | `comment-detail: standard` | One table with up to 12 rows. Every file with changes gets a row before any gets a second one. A line below counts what is left out. |
| Full | `comment-detail: full` | One table across all files, up to the size limit of a comment |

### The first comment

When a pull request adds the workflow but changes no file that can be reviewed, the comment says how many files of the repository can be reviewed. Below that it shows an example: the review of an earlier commit, if one of the last five changed such files. For this the workflow lists its own path under `on.pull_request.paths`, as the one in the README does. The first review of a changed file replaces this comment.

### What to print again

When STL, 3MF or OBJ files changed, the comment and the job summary start with a list by file name that you can paste into release notes. With **Brief**, the comment only has the numbers.

- **Print again.** The shape changed, or bodies in the file came or went. Items that were only switched on or off for printing are under **May have changed**.
- **May have changed, check yourself before printing.** No change was found, but the files are not proven to hold the same shape. Files that were not compared, inconclusive results and parts that moved or turned are here too.
- **Not compared, the run was stopped.** The review ended before these files.
- **New** and **Removed.** Files that this pull request adds or deletes.
- **Same shape.** Both files have exactly the same triangles. In a 3MF everything else is equal as well, apart from dates and preview pictures.

A part that you save again from the same program with the same settings normally lands in **Same shape**. After a round trip through another program or a slicer it lands in **May have changed**. So does a 3MF in which only print settings changed.

### The job summary

The summary of the workflow run has the Standard table, the preview link and the detailed report of every file, whichever style you choose. Pull requests from forks get no comment, only this summary. GitHub shows at most 1 MiB of it. The JSON report has everything.

## How the workflow runs

- It compares the pull request with the commit where its branch left the target branch. This needs `fetch-depth: 0`. Set `base` to compare with another commit.
- It skips drafts. The comment appears with the first finished file and is updated as further files finish.
- Keep the `concurrency` block. It cancels the older run when a newer one starts, so that the two do not write the comment side by side. To repeat a review, re-run the newest run.
- Check the commit in the comment before relying on it. A comment can stay unfinished, such as at **2 of 7 files compared**, when GitHub stopped the job or did not accept the comment.
- Without `fail-on` the check is green, also when a file was not compared. The comment then says at the top how many. Leave the workflow out of required checks: GitHub can leave a required check pending when its path filter skips the run.

In a private repository, runs use your Actions minutes. Lower `timeout-minutes` and `time-limit` to cap them.

### Files that are added

An added file has nothing to be compared with. One line gives its size and number of parts, such as **Added · 120 × 80 × 40 mm · 12 parts**, and says when it is an exact copy of an unchanged file. When the file has no unit, the line names the unit that it was read in. When the file cannot be measured in full, the line only says **Added**. This does not change the check.

### Files that cannot be read

A file can be sound and still be outside the [supported formats](formats.md), such as a robot description with Xacro macros. It is listed as **Not compared** with the reason, and counted at the top. To leave such files out, use the `paths` input.

### When something takes too long

| | Limit | Then |
| --- | --- | --- |
| One part | A quarter of the time left for its file, while other parts wait | Its shape is reported as inconclusive. The other parts get their normal result. |
| One file | 30 minutes for a pair of STEP files, 10 minutes for other formats. Less when `time-limit` leaves less | It is reported as not compared, with the reason. The same happens when it needs too much memory. |
| The whole review | `time-limit` | The report has the files that were compared and names the others. |

Files are compared from the smallest to the largest. A review shows at most 50,000 changes in all files together. Files after that are listed as not compared.

### Give a review more time

Without `time-limit`, a review that takes longer than `timeout-minutes` is stopped with the job, which goes red and leaves no job summary and no JSON report. Set both, and leave about five minutes between them for the installation and the report:

```yaml
    timeout-minutes: 60
```

```yaml
        with:
          time-limit: 3300
```

`time-limit` is in seconds and goes under `with:`. Under `env:` it does nothing. The default, 0, means no limit.

## Tune the comparison

- **`paths`** selects the files that the Action reviews, as Git pathspecs, one per line or separated by spaces. The `paths` of the workflow decide when GitHub starts a job. Write `?` for a space in an exclusion, as in `:!old?parts/*`. SVG, Gerber and drill files are reviewed only when this input names them.

  ```yaml
          with:
            paths: |
              CAD files/
              fixtures/*.step
  ```

- **`unit`** (`mm`, `cm`, `m` or `in`) is the unit of files without one. The default is `mm`. Robot meshes are often drawn in metres. Read as millimetres, an edit of 60 mm is then 0.06 mm and stays below the threshold.
- **`surface-threshold`** (0.001 to 100) is for sampled comparisons, in millimetres. The default is 0.15. Exact STEP checks ignore it.
- **`fail-on`** turns the check red for the changes that you name, separated by commas, such as `geometry_modified,removed`. It also turns red when something could not be compared, so that the rule could not be checked. The categories are `added`, `removed`, `geometry_modified`, `geometry_inconclusive`, `position_modified`, `hierarchy_changed`, `quantity_changed`, `property_changed`, `metadata_changed` and `unresolved_identity`. A deleted file counts as `removed` and an added one as `added`, unless it is an exact copy of an unchanged file. What was left out, such as a text in a drawing, matches no category.
- **Files that moved.** A file that moved to another folder and was exported again is compared with the old one when it kept its name and the match is clear. Otherwise the files are listed as deleted and added, and the job summary says why.

A green check says that the review ran. It does not say that every file was compared, or that the change is right.

## Check prints against the STEP files

Many projects keep STL files for printing beside the STEP design. Set `stl-dir` to the folder that holds them:

```yaml
        with:
          stl-dir: prints
```

For each STEP file that the pull request modified or renamed, the job summary lists the STL files that may belong to a changed or new part: those within 2% of its volume and 3% of its surface area. A pull request that changes only STL files gets no such list.

- **A changed STL** is also compared with the surface of the new part. A match means that no checked point was more than 0.15 mm away. Mirrored prints are named.
- **An unchanged STL** is listed by size only. A moved hole or a mirrored part can keep both measurements, so open both files in Studio before printing.

Use STL files in millimetres. Prints are checked after every file was compared. A print check that did not finish is reported and does not fail the check.

## The JSON report

The run keeps `compair-report.json` as an artifact for 14 days. At the top it has `schemaVersion`, `tool`, `baseCommit`, `headCommit` and `files`. `baseCommit` is the commit where the branch left its target. Each changed file has a `state`:

| `state` | Meaning |
| --- | --- |
| `analyzed` | The files were compared. The result is in `report`. |
| `review_required` | The same, and a change matches `fail-on`. |
| `added`, `deleted` | There is only one revision. |
| `unsupported` | This kind of file cannot be read. `reason` says why. |
| `comparison_failed` | The comparison failed, or needed too much time or memory. `reason` says which. |
| `not_finished` | The run was stopped before this file. |

Other fields:

- `basePath` or `headPath` is `null` for a revision that does not exist.
- `reviewRequired` is `true` for an added or deleted file that `fail-on` matches.
- `contents`, for an added file that was read: `dimensionsMm`, `parts`, and `assumedUnit` when the file has no unit.
- `printCheck` says why the check of the prints was not finished.
- `previewable` is `false` for a file above 100 MB, which Studio does not open.
- `timeLimitSeconds` is there when the time limit was not enough.
- `fileStatus` is the letter from Git. `R` without a number is a pair that the Action found itself.

## Usage count

A run sends the word `action` to [the usage counter](../site/README.md#comparisons) of Compair, and nothing about the repository, its files or its people. A run in a private repository does too. To turn this off, add this at the top level of the workflow:

```yaml
env:
  DO_NOT_TRACK: "1"
```

## Custom author

By default GitHub posts as `github-actions[bot]`. To use another name and logo, install a GitHub App that you own.

1. [Register a private GitHub App](https://github.com/settings/apps/new?name=Compair%20Review&description=Review%20changes%20on%20pull%20requests.&url=https%3A%2F%2Fcompair3d.vercel.app%2F&public=false&webhook_active=false&pull_requests=write). Choose an available name. Leave webhooks off. Grant **Pull requests** read and write access.
2. Upload a square logo in the app settings. Install the app on the target repository only.
3. In the repository, open **Settings → Secrets and variables → Actions**. Store the PEM private key as the secret `COMPAIR_APP_PRIVATE_KEY`. Then save the Client ID of the app as the variable `COMPAIR_APP_CLIENT_ID`. Never commit the key.
4. Add this step before the Compair step:

   ```yaml
         - name: Authenticate the review app
           id: identity
           if: >-
             github.event.pull_request.head.repo.full_name == github.repository &&
             github.actor != 'dependabot[bot]' &&
             vars.COMPAIR_APP_CLIENT_ID != ''
           uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc # v3.4.0
           with:
             client-id: ${{ vars.COMPAIR_APP_CLIENT_ID }}
             private-key: ${{ secrets.COMPAIR_APP_PRIVATE_KEY }}
             permission-pull-requests: write
   ```

   And these two inputs to the Compair step:

   ```yaml
           with:
             app-slug: ${{ steps.identity.outputs.app-slug }}
             github-token: ${{ steps.identity.outputs.token || github.token }}
   ```

5. Run a review from a branch of the same repository. The app posts its own comment. Earlier comments keep their author.

Keep the key out of jobs for forks, and do not run scripts of a pull request in a job that has it. Without the variable, the workflow uses the built-in token.

## Remove the review

Delete `.github/workflows/cad-review.yml` from every branch that receives pull requests.

- If you made the check required, first remove it from the branch protection rule or ruleset. Otherwise pull requests wait for a check that never starts.
- Earlier comments stay until you delete them.
- If you set up a [custom author](#custom-author), also uninstall and delete the GitHub App, and delete the secret `COMPAIR_APP_PRIVATE_KEY` and the variable `COMPAIR_APP_CLIENT_ID`.
