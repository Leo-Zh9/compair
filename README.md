# Compair

Compare two versions of a 3D model, drawing or circuit board in the browser, and review the changes on GitHub pull requests.

[Open Studio](https://compair3d.vercel.app/studio/?files=1) · [See a review on a pull request](https://github.com/Leo-Zh9/compair/pull/440#issuecomment-8148359895) · [Documentation](docs/README.md)

![Two versions of a bionic hand in Compair. Added parts are green, removed ones red and reshaped ones orange](docs/screenshots/review.png)

## In the browser

[Studio](https://compair3d.vercel.app/studio/?files=1) compares a 3D model with up to four later versions, or two drawings, robots, boards or chip layouts. It also opens the files of a public pull request. STL, OBJ, PLY and BREP files do not say their unit, so choose it yourself. To look around first, open a sample: Satellite Circuit, RC Race Car, Blade Server or Bionic Hand.

Files you open are not uploaded. A copied link never holds a file. [What a link holds](https://compair3d.vercel.app/docs/#sharing)

A file can have up to 100 MB, 5,000 parts and four million triangles. [More on limits](docs/formats.md#limits)

## On pull requests

The check reviews STEP, IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE, URDF, expanded Xacro and text (ASCII) DXF files.

Add this workflow as `.github/workflows/cad-review.yml` in a pull request that is not a draft. The first comment says how many of your files can be reviewed. After that, each pull request that changes one of them gets a comment that lists what changed. Do not make it a required check.

<details>
<summary>Show workflow</summary>

```yaml
name: Compair review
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

</details>

Add optional settings to the same `with:` block:

```yaml
        with:
          time-limit: 3300
          unit: mm
          stl-dir: prints
```

- **Units.** STL, OBJ, BREP and DXF files without a unit are read as millimetres, unless you set `unit` to `cm`, `m` or `in`.
- **Prints.** With `stl-dir`, the job summary also lists the STL files in that folder that may belong to a changed STEP part.
- **Forks.** Pull requests from forks get only the job summary.
- **Cost.** In a private repository, runs use your Actions minutes. Lower `timeout-minutes` and `time-limit` to cap them.

The [review guide](docs/github-review.md) has every setting.

## With a coding agent

Paste this to your agent in your own repository:

```
Add the Compair review to this repository. Follow https://raw.githubusercontent.com/Leo-Zh9/compair/main/AGENTS.md
```

To compare files instead, ask it to compare them and give it the same link. [AGENTS.md](AGENTS.md) has the steps, and [the skill](skills/compair/SKILL.md) works with agents that load Agent Skills.

## Formats

Studio reads all of these. The last column marks the ones that the workflow above reviews.

| Files | What is compared | On pull requests |
| --- | --- | --- |
| STEP | Shape, placement, assembly and quantities | Yes |
| IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE | Shape and placement of parts or meshes | Yes |
| FreeCAD, PLY | Shape and placement of parts or meshes | |
| Rhino 3DM (Beta) | Shape and placement of objects by the meshes saved in the file | |
| IFC (Beta) | Shape, placement, storey and properties of building objects | |
| URDF, expanded Xacro | Link and joint properties, not the meshes they refer to | Yes |
| Gazebo SDF, MuJoCo MJCF | Link and joint properties, not the meshes they refer to | |
| DXF | Lines, circles, arcs, ellipses, splines, polylines and blocks | Only as text (ASCII) |
| AutoCAD DWG (Beta) | The same as DXF, in the formats of AutoCAD R13 to 2018 | |
| SVG, LightBurn (Beta) | Outlines for laser cutting by layer and color, not cut settings | |
| Gerber, Excellon drill | Pads, tracks, areas, holes and slots of one layer of a circuit board | |
| KiCad boards (`.kicad_pcb`) | Footprints, pads, tracks, vias, zones, graphics, texts and the board outline | |
| KiCad schematics (`.kicad_sch`, older `.sch`) | Symbols and their fields, labels, wires, and which pins are connected on the sheet. Connections are not compared in `.sch` files | |
| Eagle boards (`.brd`) and schematics (`.sch`) | Parts, pads, tracks, vias, polygons, graphics and texts; symbols, labels, wires and the pins on each net, on all sheets | |
| GDSII chip layouts (`.gds`) | Shapes, paths, texts and placed cells, for each cell and layer | |

**Beta** types are still being tested, so also check important results yourself. Export SolidWorks, Fusion and Onshape designs as STEP. The [format guide](docs/formats.md) lists the limits.

The Action compares STEP pairs with exact geometry checks. Other shapes, and all shapes in the browser, are sampled, which can miss small edits. A result can be inconclusive. There are [reports on real files](results/real/README.md).

## Run locally

Install the [`compair` command](docs/integrations/step-cli.md) for exact STEP comparisons in a terminal. It is tested on Linux x86-64 only.

## Report a problem

Something missed or wrong? See [how to report a comparison problem](docs/contributing.md#report-a-comparison-problem). To work on Compair, see the [development guide](docs/development.md).

## What is counted

The site counts page views and finished comparisons, without file names or contents. The Action and the command line tools send one word for each finished run. `DO_NOT_TRACK=1` turns that off for both.

## License

The code is [MIT licensed](LICENSE). Each sample keeps the license of its design, with source and attribution beside it. The hand in the picture is [OpenHand](https://github.com/AleksaHeler/OpenHand) by AleksaHeler (MIT). The browser loads these as separate files: occt-import-js and Open CASCADE (LGPL-2.1, unmodified), dwgdxf (MIT) with acadrust (MPL-2.0) for DWG, rhino3dm (MIT) for Rhino, and web-ifc (MPL-2.0) for IFC.
