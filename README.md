# Compair

Compair shows what changed between two versions of a CAD file, in the browser or on a GitHub pull request.

[Open Studio](https://compair-cad.vercel.app/studio/?files=1) · [See a review on a pull request](https://github.com/Leo-Zh9/compair/pull/440#issuecomment-8148359895) · [Documentation](docs/README.md)

![two versions of a bionic hand in Compair: added parts are green, removed ones red and reshaped ones orange](docs/screenshots/review.png)

## In the browser

[Studio](https://compair-cad.vercel.app/studio/?files=1) compares a base model with up to four revisions, two URDF, Xacro, SDF, DXF, SVG, LightBurn, DWG, MuJoCo, KiCad, Eagle, Gerber or GDSII files, or the files of a public pull request. Check the units for STL, OBJ, PLY and BREP. To look around first, open a sample: Satellite Circuit, RC Race Car, Blade Server or Bionic Hand.

Files you open are not uploaded. A copied link never holds a file, but it can hold view settings, file fingerprints, version names you typed, a public pull request's repository and paths, and any issue or pull request you linked.

## On pull requests

Add this workflow as `.github/workflows/cad-review.yml` in a pull request (no draft, those are skipped). The first comment says how many of your files can be reviewed. After that, a pull request that changes a CAD file gets one comment that lists what changed. Do not make it a required check.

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

STL, OBJ, BREP and DXF files without a unit are read as millimetres, unless you set `unit` to `cm`, `m` or `in`. With `stl-dir`, the job summary lists candidate prints by volume and surface area. Compare their surfaces to verify changes such as a moved hole. Pull requests from forks get only the job summary. In a private repository, runs use your Actions minutes. Lower `timeout-minutes` and `time-limit` to cap them. The [review guide](docs/github-review.md) has every setting.

## With a coding agent

Paste this to your agent in your own repository:

```
Add Compair CAD review to this repository. Follow https://raw.githubusercontent.com/Leo-Zh9/compair/main/AGENTS.md
```

To compare files instead, ask it to compare them and give it the same link. [AGENTS.md](AGENTS.md) has the steps, and [the skill](skills/compair/SKILL.md) works with agents that load Agent Skills.

## Formats

| Files | What is compared |
| --- | --- |
| STEP | Shape, placement, assembly and quantities |
| IGES, BREP, FreeCAD, STL, OBJ, PLY, 3MF, GLB, glTF, DAE | Shape and placement of parts or meshes |
| Rhino 3DM (Beta) | Shape and placement of objects by the meshes saved in the file |
| IFC (Beta) | Shape, placement, storey and properties of building objects |
| URDF, expanded Xacro, Gazebo SDF, MuJoCo MJCF | Link and joint properties, not the meshes they refer to |
| Basic ASCII DXF | Lines, circles, arcs, ellipses, splines, polylines and blocks |
| AutoCAD DWG (Beta) | The same as DXF, in the formats of AutoCAD 2000 to 2018 |
| SVG, LightBurn (Beta) | Outlines for laser cutting by layer and color, not cut settings |
| Gerber, Excellon drill | Pads, tracks, areas, holes and slots of one layer of a circuit board |
| KiCad boards (`.kicad_pcb`) | Footprints, pads, tracks, vias, zones, graphics, texts and the board outline |
| KiCad schematics (`.kicad_sch`) | Symbols and their fields, labels, wires, and which pins are connected on the sheet |
| Eagle boards (`.brd`) and schematics (`.sch`) | Parts, pads, tracks, vias, polygons, graphics and texts; symbols, labels, wires and the pins on each net, on all sheets |
| GDSII chip layouts (`.gds`) | Shapes, paths, texts and placed cells, for each cell and layer |

**Beta** types are still being tested. Export SolidWorks, Fusion and Onshape designs as STEP. The [format guide](docs/formats.md) lists the limits.

The workflow above reviews STEP, IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE, URDF, Xacro and DXF files. Open the other types in Studio.

The Action compares STEP pairs with exact geometry checks. Other shapes, and all shapes in the browser, are sampled, which can miss small edits. A result can be inconclusive.

## Run locally

Install the [`compair` command](docs/integrations/step-cli.md) for exact STEP comparisons in a terminal. To work on Compair, see the [development guide](docs/development.md). There are also [reports on real revisions](results/real/README.md) and [benchmarks](docs/benchmarks.md).

## License

The code is [MIT licensed](LICENSE). Sample CAD data keeps the license of its design, with source and attribution beside each sample. The browser loads occt-import-js and Open CASCADE (LGPL-2.1) as separate, unmodified files, for a DWG also dwgdxf (MIT) with acadrust (MPL-2.0), for Rhino files rhino3dm (MIT), for IFC files web-ifc (MPL-2.0), and for compressed glTF files draco3d (Apache-2.0).
