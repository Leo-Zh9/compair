# Compear

See what changed between two engineering revisions.

Review CAD exports, 3D meshes, robot descriptions and basic drawings. Inspect changed parts in the browser or get a report on a GitHub pull request.

[Open the site](https://compear.vercel.app/) · [Compare files](https://compear.vercel.app/compare/?files=1) · [Formats and limits](docs/formats.md) · [Documentation](docs/README.md)

![A changed Jubilee extruder in Compear](docs/screenshots/review.png)

## Review a change

1. Choose the old and new files. Check the units for STL, OBJ or BREP.
2. Select a change to focus the view. Swipe between revisions, hide parts or isolate the selection.
3. Mark changes for investigation or acceptance. Export a Markdown or JSON report to share the review.

Files stay on your device. View links preserve the camera, selection and visibility. Teammates need the same two files. Decisions are saved in your browser and included in report exports.

Try the public Jubilee, Stealthburner and Voron Tap revisions, or choose the robot arm example in the file picker.

## Supported files

| Files | Review |
| --- | --- |
| STEP / STP | Shape, placement, assembly and quantity changes |
| IGES / IGS, BREP | Parts and surfaces |
| STL, OBJ, 3MF | Mesh changes, including comparisons across formats |
| GLB, glTF, DAE | Static geometry and transforms |
| URDF, expanded Xacro | Link and joint properties, mass, inertia, limits and geometry references |
| Basic ASCII DXF | Lines, circles, arcs, splines and lightweight polylines |

Browser comparisons use sampled geometry and can miss small edits. The GitHub Action uses exact geometry checks for STEP pairs and the browser engine for other formats. Results can be inconclusive.

Export native SolidWorks, Fusion and Onshape designs before review. External robot meshes require separate geometry comparisons. [Read the format guide](docs/formats.md) for units, supported subsets and file limits.

## Use it with your team

- Review an assembly change before approving a pull request.
- Compare a revised printed part against its previous export.
- Check changes to robot mass, joint limits or collision declarations.
- Compare two design exports received from a supplier.

## GitHub Action

[See the bot review a robot arm and mounting plate](https://github.com/Leo-Zh9/datum/pull/6#issuecomment-7835386209) · [Configure the review](docs/github-review.md)

Add this workflow as `.github/workflows/cad-review.yml` in a pull request. The first comment appears there: how many of your files can be reviewed, and the review of an earlier change as an example, if there is one. From then on the workflow updates one comment on same-repository pull requests. Forks get the job summary and JSON report. Keep this workflow optional and independent of deployment.

<details>
<summary>Show workflow</summary>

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
concurrency:
  group: datum-cad-${{ github.event.pull_request.number }}
  cancel-in-progress: true
permissions:
  contents: read
  pull-requests: write
jobs:
  cad-review:
    if: github.event.pull_request.draft == false
    timeout-minutes: 5
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
          lfs: true
      - uses: Leo-Zh9/datum@dbc9f4dea9c0596fad3e2d34bed0a81994a20c87
        with:
          comment-detail: standard
```

</details>

The repository and the command are still called `datum`.

Choose `brief`, `standard` or `full` for `comment-detail`. For a read-only review, set `comment: "false"` and remove `pull-requests: write`. The report includes the same evidence in every mode.

STL and OBJ files carry no unit and are read as millimetres, so set `unit` to `cm`, `m` or `in` when yours are drawn in another one.

To review only some files, set `paths`. Put each path on its own line, so that a path can contain spaces.

```yaml
        with:
          paths: |
            CAD files/
            fixtures/*.step
```

If you keep STL files for printing beside the STEP files, set `stl-dir` to their folder.

```yaml
        with:
          stl-dir: prints
```

The job summary then lists which prints changed and which STL files still have the old shape. [How the print check works](docs/github-review.md#check-prints-against-the-step-files).

**🔗 Preview in browser** opens public revisions side by side. Switch files, inspect a change and copy the view to a teammate. Private repositories use GitHub reports and local file selection. [Set up a custom GitHub App author](docs/github-review.md#custom-author).

## Run locally

The browser reviewer requires Node 24.

```sh
cd site
npm ci
npm run dev
```

Open http://localhost:3000. To compare files from the terminal with the same engine, run `node scripts/review.mjs old.stl new.obj` from `site/`.

The Go CLI and full workbench provide exact STEP comparison, interference analysis and checks against released STL files. See [development and CLI setup](docs/development.md).

## Evidence

The public samples use real revisions with source commits and licenses. Examples include a Stealthburner latch edit, moved holes in a VzBoT panel and a Jubilee wedge plate rotated in place.

[Real revision reports](results/real/README.md) · [Benchmark summary](docs/benchmarks.md) · [Evaluation protocol](docs/evaluation.md) · [Architecture](docs/architecture.md)

## License

The code is [MIT licensed](LICENSE). Sample CAD data keeps its upstream GPL-3.0 or CC-BY-4.0 license, with source revisions and attribution beside each sample. The browser loads occt-import-js and Open CASCADE under LGPL-2.1 as separate, unmodified files.
