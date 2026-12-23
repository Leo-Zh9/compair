# Development

The public reviewer lives in `site/`. It is a static Next.js application. Geometry parsing and comparison run in a browser worker.

## Public reviewer

Use Node 24.

```sh
cd site
npm ci
npm run dev
```

Open http://localhost:3000. Before committing, run the checks below.

```sh
npm run typecheck
npm test
npm run build
```

To check the browser workflow, start the site in one terminal, then run the following in another.

```sh
npx playwright install chromium
npm run test:browser
```

Set `BASE` to check a different local or deployed URL. Set `CHROMIUM_EXECUTABLE_PATH` to use an existing Chromium installation. The browser check covers file validation, import failure recovery, cancellation, review exports, the before-and-after divider and responsive layouts.

The build produces `site/out/`. Vendor files include the unmodified Open CASCADE reader, its licenses and the bundled comparison worker. Public sample geometry is committed and does not need regeneration for UI changes.

## Exact STEP tools

Use Go 1.27, Python 3.12, uv, Node 24, pnpm 10 and PostgreSQL 16 binaries. FreeCAD is needed only to regenerate fixtures.

```sh
make setup
services/api/bin/datum diff old.step new.step
services/api/bin/datum git BASE HEAD CAD/frame.step
services/api/bin/datum analyze -exhaustive assembly.step
```

For a renamed file, provide both paths after the revisions. `-format json|csv` exports a report. `-fail-on geometry_modified,removed` exits with status 1 for the selected categories. `-time-limit 90s` stops after that time. A part whose shape check did not finish is then reported as inconclusive, and the command exits with status 124 if the files could not be read in time. There is no limit by default.

```sh
services/api/bin/datum git BASE HEAD CAD/old.step CAD/new.step
services/api/bin/datum reprint -stl STLs BASE HEAD CAD/assembly.step
```

`reprint` matches released STL files to STEP parts and reports which prints need updating. `-report FILE` reuses the JSON report that `datum git` wrote for the same files with `-json-output`. See the [Clockwork2 report](../results/real/stealthburner-cw2-reprint.md).

`datum describe FILE.step` prints the size of one file and its number of parts as JSON, for a file that has no other revision. `node site/scripts/review.mjs --describe FILE` does the same for every other format. With a revision, both read the file from Git: `datum describe -json-output FILE REV PATH` and `review.mjs --describe PATH REV FILE`.

| Field | Meaning |
| --- | --- |
| `size_mm` | Width, depth and height, along the axes of the file. A drawing has two numbers, and its texts and dimensions do not count for them. |
| `mm_per_unit` | Only when the file does not state its unit: the unit it was read in, from the `unit` settings. |
| `parts` | The parts as they are placed, so a screw that is used eight times counts eight times. An STL has no such number. |
| `entities` | Everything in a drawing. A block counts with what is in it, each time it is placed. |
| `links`, `joints`, `moving_joints` | For a robot. It has no size, because its meshes are in other files. |

## Full workbench

Docker Compose starts PostgreSQL, Kafka, object storage, the Go API, workers, migrations, the web workbench and Prometheus.

```sh
make up
make smoke
make down
```

Open http://localhost:13000. Review decisions in the public browser app are local. The full workbench stores decisions in PostgreSQL.

## Geometry and benchmarks

`make test` runs Go and Python checks and starts a local PostgreSQL instance. `make fixtures` regenerates the controlled cases. `make datasets` fetches public revision pairs. `make workloads` creates the generated benchmark assemblies.

Run `make bench-a` through `make bench-d` after fetching the datasets and generating the workloads. The [benchmark summary](benchmarks.md), [evaluation protocol](evaluation.md) and [raw results](../results/README.md) describe the workloads and measured limits.

## Deployment

Vercel publishes `site/` from a chosen commit of `main`, a few times a day at most. A merge alone does not publish it. To see a branch, run it locally as above. GitHub Pages builds the same app under `/datum/` when enabled. Keep `site/out/` under 28 MB. CAD samples retain their upstream licenses. Each published sample includes source revisions and attribution.

See the [site development guide](../site/README.md) for asset generation and sample maintenance.
