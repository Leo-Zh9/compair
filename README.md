# Datum

See what changed between two engineering revisions.

Compare CAD exports, 3D meshes, robot descriptions and basic drawings. Inspect changed parts in the browser or get a report on a GitHub pull request.

[Open Datum](https://datum-diff.vercel.app/) · [Compare files](https://datum-diff.vercel.app/compare/?files=1) · [Formats and limits](docs/formats.md) · [Documentation](docs/README.md)

![Datum comparing a Jubilee extruder revision](docs/screenshots/review.png)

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
| Basic ASCII DXF | Lines, circles, arcs and straight lightweight polylines |

Browser comparisons use sampled geometry and can miss small edits. The GitHub Action uses exact geometry checks for STEP pairs and the browser engine for other formats. Results can be inconclusive.

Export native SolidWorks, Fusion and Onshape designs before review. External robot meshes require separate geometry comparisons. [Read the format guide](docs/formats.md) for units, supported subsets and file limits.

## Use it with your team

- Review an assembly change before approving a pull request.
- Compare a revised printed part against its previous export.
- Check changes to robot mass, joint limits or collision declarations.
- Compare two design exports received from a supplier.

## GitHub Action

Save the workflow below as `.github/workflows/cad-review.yml` on your default branch. It checks changed files, adds a job summary and attaches a JSON report. Same-repository pull requests also get one updated comment. Fork pull requests use the job summary.

```yaml
on:
  pull_request:
    paths:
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
permissions:
  contents: read
  pull-requests: write
jobs:
  cad-report:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
        with: { fetch-depth: 0, lfs: true }
      - uses: Leo-Zh9/datum@a4b28f7317d24beb375d97b3198aa1ef231a2def
        with:
          fail-on: ""            # e.g. "geometry_modified,removed" to fail the check
```

The workflow pins the tested multi-format revision. Remove file patterns your team does not review. Set `unit` for unitless geometry and `surface-threshold` for sampled surface checks. Set `fail-on: geometry_modified,removed` to require review for those changes. Comparison errors fail the check.

The Action reads files on the runner. Enable Git LFS and fetch the full history. Open both original files in the browser to inspect the report in 3D.

## Run locally

The browser reviewer requires Node 24.

```sh
cd site
npm ci
npm run dev
```

Open http://localhost:3000. To compare files from the terminal with the same engine, run `node scripts/review.mjs old.stl new.obj` from `site/`.

The Go CLI and full workbench provide exact STEP comparison, interference analysis and checks against released STL files. See [development and CLI setup](docs/development.md).

For proposed bot improvements and related integrations, see [GitHub review direction](docs/github-review.md).

## Evidence

The public samples use real revisions with source commits and licenses. Examples include a Stealthburner latch edit, moved holes in a VzBoT panel and a Jubilee wedge plate rotated in place.

[Real revision reports](results/real/README.md) · [Benchmark summary](docs/benchmarks.md) · [Evaluation protocol](docs/evaluation.md) · [Architecture](docs/architecture.md)

## License

The code is [MIT licensed](LICENSE). Sample CAD data keeps its upstream GPL-3.0 or CC-BY-4.0 license, with source revisions and attribution beside each sample. The browser loads occt-import-js and Open CASCADE under LGPL-2.1 as separate, unmodified files.
