# Compair for coding agents

Compair shows what changed between two versions of a CAD file. Pick the entry point for the task.

| Task | Use |
| --- | --- |
| Review CAD changes on pull requests ("add Compair to my repo") | [GitHub Action](#add-the-github-action) |
| Compare two STEP files or commits with exact geometry checks | [`compair` CLI](#compare-step-files-locally) |
| Compare other formats on this machine | [`review.mjs`](#compare-other-files-locally) |
| Let a person look at two files | Give them <https://compair-cad.vercel.app/studio/?files=1> (files stay on their device; there is no upload API) |

## Add the GitHub Action

Check first:

- The repository is on GitHub and holds, or will hold, STEP, STL, OBJ, 3MF, IGES, BREP, GLB, glTF, DAE, URDF, Xacro, DXF or KiCad board (`.kicad_pcb`) files. SolidWorks, Fusion and other native files are not read: the user has to export STEP.
- `.github/workflows/cad-review.yml` does not exist yet. If it does, show the user what you would change.
- Tell the user that the job asks for `pull-requests: write` to post one comment, and that runs in a private repository use their Actions minutes.

1. On a new branch, write `.github/workflows/cad-review.yml` exactly as below.

```yaml
name: CAD review
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
    paths:
      - ".github/workflows/cad-review.yml"
      - "**/*.[sS][tT][eE][pP]"
      - "**/*.[sS][tT][pP]"
      - "**/*.[sS][tT][lL]"
      - "**/*.[oO][bB][jJ]"
      - "**/*.3[mM][fF]"
      - "**/*.[iI][gG][sS]"
      - "**/*.[iI][gG][eE][sS]"
      - "**/*.[bB][rR][eE][pP]"
      - "**/*.[gG][lL][bB]"
      - "**/*.[gG][lL][tT][fF]"
      - "**/*.[dD][aA][eE]"
      - "**/*.[uU][rR][dD][fF]"
      - "**/*.[xX][aA][cC][rR][oO]"
      - "**/*.[dD][xX][fF]"
      - "**/*.[kK][iI][cC][aA][dD]_[pP][cC][bB]"
concurrency:
  group: cad-review-${{ github.event.pull_request.number }}
  cancel-in-progress: true
permissions:
  contents: read
  pull-requests: write
jobs:
  cad-review:
    if: github.event.pull_request.draft == false
    timeout-minutes: 60
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
          lfs: true
      - uses: Leo-Zh9/compair@b3982feef399606891e77d87b92f75519abebb53
        with:
          time-limit: 3300
```

2. Commit only this file. When the user agrees, push and open a pull request that is not a draft, from a branch in the same repository (a fork gets no comment).
3. Check the first run from that branch. If no check is listed yet, wait and run it again.

```sh
gh pr checks --watch
gh pr view --json comments --jq '.comments[] | select(.body | startswith("<!-- compair-revision-report -->")) | .body'
```

It worked when the `cad-review` check passes and the comment says `the review of CAD files is set up`, followed by how many files `here can be reviewed`. `Nothing will be reviewed yet` means that no file matches: check the formats above and the `paths` input. If the pull request also changes a CAD file, the comment is the review of that file instead.

4. Leave the merge to the user. After it, pull requests that change a CAD file get one comment.

### Inputs

Add them under the same `with:` as `time-limit`. Add only what the user asked for.

| Input | Default | Use |
| --- | --- | --- |
| `paths` | all readable formats | Git pathspecs of the files to review |
| `unit` | `mm` | Unit of STL, OBJ, BREP and unitless DXF: `mm`, `cm`, `m` or `in` |
| `surface-threshold` | `0.15` | Millimetres, for sampled checks. Exact STEP checks ignore it |
| `time-limit` | no limit | Seconds for the whole review, `0` for no limit. Keep 3300 |
| `base` | empty | Base commit, instead of the pull request's |
| `head` | empty | Head commit, instead of the pull request's |
| `stl-dir` | empty | Folder of print STL files to check against changed STEP files |
| `comment` | `true` | `"false"` for no comment. Then also remove `pull-requests: write` |
| `comment-detail` | `standard` | `brief`, `standard` or `full` |
| `fail-on` | empty | [Categories](#read-a-report) that turn the check red |
| `app-slug` | empty | For a [custom GitHub App](docs/github-review.md#custom-author) |
| `github-token` | `${{ github.token }}` | Token that posts the comment |

Outputs: `changed-files`, `failed`, `report-json`.

### The pinned commit

The workflow pins `b3982fe`. Keep the full SHA; do not replace it with a branch or a tag. At this commit:

- A review has no time limit of its own. A job that reaches `timeout-minutes` goes red and can leave the comment unfinished, such as at 2 of 7 files compared, so keep `time-limit` below it.
- On pull requests from the same repository, the comment appears with the first finished file and updates as further files finish.
- Keep the `concurrency` block of the workflow. A run leaves the comment of a newer run as it is, but two runs that write at the same moment can still overwrite each other.

The [review guide](docs/github-review.md) describes `main`, which can be newer.

### Action report

Without `fail-on`, a file that was not compared does not turn the check red. Read the comment, or download the JSON:

```sh
RUN_ID=$(gh run list --workflow cad-review.yml --branch "$(git branch --show-current)" --limit 1 --json databaseId --jq '.[0].databaseId')
gh run download "$RUN_ID" -n compair-cad-review-cad-review-0 -D "$(mktemp -d)/report"
```

`compair-report.json` has `baseCommit`, `headCommit` and `files`. Each file has `headPath`, `state` and, when compared, a `report` ([fields](#read-a-report)). The list is empty on the first run above.

| `state` | Meaning |
| --- | --- |
| `analyzed` | Compared |
| `review_required` | Compared, and a change matches `fail-on` |
| `added`, `deleted` | One revision only, not compared |
| `unsupported`, `comparison_failed`, `not_finished` | Not compared. See `reason` |

## Compare STEP files locally

Needs Git, Bash, Python 3.12 (or set `PYTHON`) and Go 1.27.5 (or set `GO`). The install downloads dependencies, so tell the user. It is tested on Linux x86-64 only. Clone outside the user's repository.

```sh
git clone https://github.com/Leo-Zh9/compair.git
cd compair
mkdir -p "$HOME/.local/opt"
bash docs/integrations/install-step-cli.sh "$HOME/.local/opt/compair"
export PATH="$HOME/.local/opt/compair/bin:$PATH"
COMPAIR="$(command -v compair)" bash docs/integrations/verify-step-cli.sh
```

It worked when the last line is `STEP smoke check passed: changed, policy gate, identical.` The install directory must not exist yet. [More on installing](docs/integrations/step-cli.md).

Compare two files, or one file at two commits (run that inside the user's repository; `PATH` is from its root). Options go before the file names.

```sh
OUT=$(mktemp -d)
compair diff -time-limit 90s -format json old.step new.step > "$OUT/report.json"
compair git -time-limit 90s -format json BASE HEAD CAD/frame.step > "$OUT/report.json"
```

For a renamed file, give the old and then the new path to `compair git`. `-format md` (the default) or `csv` changes the output. `-fail-on geometry_modified,removed` exits 1 when such a change is found; use it only for a rule the user gave.

## Compare other files locally

The browser's engine, on the command line. Needs Node 24. Sampled, also for STEP. Clone outside the user's repository.

```sh
git clone https://github.com/Leo-Zh9/compair.git
cd compair/site
npm ci --omit=dev --ignore-scripts
node scripts/review.mjs /path/old.stl /path/new.stl
```

This prints Markdown. For JSON as well, repeat both paths as their names and add an output file: `node scripts/review.mjs OLD NEW OLD NEW report.json`. Environment variables: `COMPAIR_UNIT`, `COMPAIR_BASE_UNIT`, `COMPAIR_HEAD_UNIT`, `COMPAIR_THRESHOLD`, `FAIL_ON`.

After a comparison, this and `compair` send the word `command-line` to Compair's usage counter, and nothing about the files. Tell the user; `DO_NOT_TRACK=1` turns it off.

## Read a report

- `counts`: number of changes by category.
- `changes`: each has `category`, `name`, and often `field`, `before`, `after`, `evidence`. It is `[]` when empty.
- `matches`: how parts were paired (STEP). An `ambiguous` or `unresolved` pairing is not certain.
- `remarks`, `undrawn`: what else to tell the user.
- `coverage`: only on sampled comparisons. Its `state` is `limited`, `partial` or `inconclusive`.

Categories for `fail-on`, `-fail-on` and `FAIL_ON`: `added`, `removed`, `geometry_modified`, `geometry_inconclusive`, `position_modified`, `hierarchy_changed`, `quantity_changed`, `property_changed`, `metadata_changed`, `unresolved_identity`. The Action rejects a misspelled name; the commands do not, and it never matches. In the Action, `added` and `removed` also match a CAD file that was added or deleted.

### Exit codes

| Code | `compair diff`, `compair git` | `review.mjs` |
| --- | --- | --- |
| 0 | Completed. There can still be changes | Completed. There can still be changes |
| 1 | A `-fail-on` category was found; the report is written | A `FAIL_ON` category was found |
| 2 | Usage or other error | Failed, also for an unknown file type |
| 65 | — | A sound file outside the supported formats |
| 66 | A damaged file | A damaged STEP, IGES or BREP file |
| 124 | Time ran out while reading the files | — |

## What Compair cannot tell

- Only STEP against STEP, in `compair` or the Action, uses exact geometry checks. They can answer `geometry_inconclusive`, and can miss a difference of about 0.001 mm or a small dent inside one face ([details](docs/geometry.md#equivalence-check)).
- Everything else, including all of the browser, samples surfaces and can miss small edits.
- It does not see feature history, constraints or materials, and it does not check tolerances or approve a design.
- URDF and Xacro: link and joint properties, not the meshes they point to. See [formats](docs/formats.md) for each format's limits.

## Do not

- Do not say "unchanged" or "passed" because of exit 0, a green check or an empty `changes`. Report inconclusive results and files that were not compared as such.
- Do not use a report from an earlier run after a command failed, or fill in a missing measurement.
- Do not push, open or merge a pull request unless the user asked.
- Do not make the check required, add `fail-on` without the user's rule, switch to `pull_request_target`, or add secrets or permissions.
- Do not upload CAD files or reports to other services. Reports hold part names and dimensions.

## Changing this repository

| Path | What |
| --- | --- |
| `site/` | Website and browser comparison engine |
| `services/api/` | Go service and the `compair` CLI |
| `workers/geometry/` | Python geometry worker |
| `action.yml`, `.github/actions/revision-report/` | GitHub Action |
| `skills/compair/` | Agent skill |
| `docs/` | Guides |

### Checks

Run those for the parts you changed, from the repository root. The last two need the tools from `make setup`.

```sh
cd site && npm ci && npm run typecheck && npm test && npm run build
cd .github/actions/revision-report && python3 -m unittest test_comment test_plan
cd .github/pr-guard && python3 -m unittest test_guard
cd services/api && go vet ./... && go test ./...
workers/geometry/.venv/bin/python -m pytest -q workers/geometry/tests
./scripts/ci-checks.sh
```

### Protected files

[The PR guard](.github/pr-guard/guard.py) checks pull requests from `work/` branches and forks. Do not edit these there, or work around the guard; say what a person has to change.

`.github/workflows/` `.gitignore` `action.yml` `LICENSE` `AGENTS.md` `SKILL.md` `docs/evaluation.md` `services/api/cmd/bench-match/` `fixtures/` `results/` `scripts/ci-checks.sh` `scripts/fresh_pairs.py` `site/scripts/quality.mjs` `site/scripts/quality-facts.json` `site/vercel.json` `site/tsconfig.json` `site/next.config.ts` `package.json` `package-lock.json` `pnpm-lock.yaml` `.npmrc` `go.mod` `go.sum` `pyproject.toml` `requirements.lock` `conftest.py` `pytest.ini`

Other hidden files and upper-case Markdown files other than READMEs are protected too, except inside `.github/actions/`. The guard also rejects skipped or weakened tests, silenced errors, product code that names test data, and more than 600 added lines outside tests.

A test ([agent-docs.test.mjs](site/scripts/agent-docs.test.mjs)) checks this file and the skill against the source. Moving the pinned commit or changing an input or the CLI means updating them in the same pull request, so it comes from a branch in this repository outside `work/`.
