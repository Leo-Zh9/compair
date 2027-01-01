# Architecture

Two comparison engines serve four entry points.

| Entry point | Runs on | Engine |
| --- | --- | --- |
| Studio, `site/` | Static Next.js page and a browser worker | Sampled |
| GitHub Action, `action.yml` | GitHub runner | Exact for STEP pairs, sampled for the rest |
| `compair`, `services/api/cmd/compair` | Your machine | Exact, STEP only |
| `site/scripts/review.mjs` | Your machine, with Node | Sampled |

## Sampled engine

`site/src/formats/compare.ts` dispatches models, robot descriptions, drawings, boards, schematics and chip layouts. Model importers convert coordinates to millimetres and keep available node transforms and component paths. The mesh comparator pairs parts, checks descriptors and samples matched surfaces in both directions. Robots, drawings, boards and schematics are compared by property, and GDSII layouts cell by cell. A DWG is turned into DXF first. External resources stay unopened.

In the browser, `site/scripts/parse-worker.ts` runs the comparison in a worker that can be cancelled. Files and review decisions stay on the device.

## GitHub Action

The Action takes the two versions of a file out of Git and Git LFS, so the engines need no repository. It writes a job summary and a JSON artifact, and keeps one comment on pull requests from the same repository. Pull requests from forks get only the summary and the artifact. See the [review guide](github-review.md).

## Exact STEP engine

```
compair (Go, services/api)                   compair-geom (Python, workers/geometry)
  extraction, cached by file hash    ──►       extract: STEP → parts, placements, B-reps, meshes
  matching and change classification ──►       equivalence, explain: shape checks
  interference analysis              ──►       parts, interfere: properties and contact
  Markdown, JSON or CSV report
```

Go does the matching, classification, cache keys and reports. It never parses STEP. For `compair reprint` it reads STL files itself. It starts the Python worker as a subprocess. The worker reads STEP and does all geometry with Open CASCADE. See [revision matching](revisions.md) and [geometry checks](geometry.md).

## Incremental analysis

Every unit of work has a key made from all of its inputs (`services/api/internal/analysis`):

| Unit | Key inputs | Survives |
|---|---|---|
| part properties | B-rep hash, algorithm version | renames, moves |
| interference pair | both B-rep hashes, relative placement A⁻¹B, algorithm version, tolerances | renames, moving the whole sub-assembly |
| assembly summary | Merkle content hash of the sub-tree, pair keys below it | renames |

Baseline mode computes every distinct unit once. Incremental mode reads the cache first. `compair analyze` always computes everything. Given the previous revision, it reuses the candidate pairs of occurrences that did not move or change, and runs the broad phase only for the others. Inconclusive kernel results are never cached. `compair verify-incremental` checks that both modes agree.

## Removed: self-hosted workbench

A web app with uploads, a job queue, PostgreSQL, Kafka and object storage was part of this repository until commit [`a1bb0ac`](https://github.com/Leo-Zh9/compair/tree/a1bb0ac7137be5aea0e7ced140ae585774e17172). Its [design](https://github.com/Leo-Zh9/compair/blob/a1bb0ac7137be5aea0e7ced140ae585774e17172/docs/architecture.md#self-hosted-step-stack) is described there. What is left of it needs its database or queue: `compair-api`, `bench-db` and `bench-incremental` in `services/api/cmd/`, the packages `api`, `blob`, `events`, `jobs`, `metrics` and `store` in `services/api/internal/`, and `worker.py` and `storage.py` in `workers/geometry/compair_geom/`.
