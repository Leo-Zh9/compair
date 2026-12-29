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
services/api/bin/compair diff old.step new.step
services/api/bin/compair git BASE HEAD CAD/frame.step
services/api/bin/compair analyze -exhaustive assembly.step
```

For a renamed file, provide both paths after the revisions. `-format json|csv` exports a report. `-fail-on geometry_modified,removed` exits with status 1 for the selected categories. `-time-limit 90s` stops after that time. A part whose shape check did not finish is then reported as inconclusive, and the command exits with status 124 if the files could not be read in time. Status 66 means that a file is damaged. There is no limit by default.

```sh
services/api/bin/compair git BASE HEAD CAD/old.step CAD/new.step
services/api/bin/compair reprint -stl STLs BASE HEAD CAD/assembly.step
```

`reprint` finds candidate released STL files for changed STEP parts and reports evidence for reviewing them. `-report FILE` reuses the JSON report that `compair git` or `compair diff` wrote for the same files with `-json-output`. `compair prints` and `compair reprint -prints` do the same in two steps, and only the first one needs the repository. The Action uses these. See the [Clockwork2 report](../results/real/stealthburner-cw2-reprint.md) for a historical report.

Add `-json-output shortlist.json` before the revisions or file arguments to write
`compair.print-shortlist/1` alongside the unchanged Markdown output. Its records
separate measured sample matches, mirrors, measured non-matches, size-only
candidates, missing or unproven correspondence, and checks that did not finish.
These are advisory file-change findings, not a recommendation that a print is
safe or unnecessary. The output includes exact Git commit/blob identifiers when
available, normalized report digests, and SHA-256/length of observed STEP and
candidate STL files where bytes are present (512 MiB total pin-read budget).
Git blobs can identify LFS pointers; cached descriptors do not establish a
resolved-file pin. Staged manifests and supplied reports are not independently
verified; mutable local files are observed at output time. A failed command
produces no new shortlist: do not reuse a previous output after a nonzero exit.
The [frozen benchmark](print-shortlist-benchmark.md) records the source cases
and matcher limits.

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

Vercel publishes `site/` from a chosen commit of `main`, a few times a day at most. A merge alone does not publish it. To see a branch, run it locally as above. GitHub Pages builds the same app under `/compair/` when enabled. Keep `site/out/` under 28 MB. CAD samples retain their upstream licenses. Each published sample includes source revisions and attribution.

See the [site development guide](../site/README.md) for asset generation and sample maintenance.

### Local extraction cache

The native STEP tools reuse extracted geometry in `COMPAIR_CACHE` (otherwise
the operating system's user cache directory). Keep this directory on a
trusted local filesystem, not in the repository being reviewed or in a
shared cache exposed to untrusted jobs. Entries can contain derived CAD
geometry; do not publish or upload them as workflow caches.

Concurrent native comparisons of the same source and worker version share
one extraction. A publisher holds a filesystem lock and writes to a private
temporary directory before publishing the complete result; a failed or
time-limited worker cannot replace a valid entry. Lock files are retained so
waiting processes always refer to the same lock. Remove the cache only when
no comparisons are using it.

The extraction manifest must parse, and its source digest, when present,
must match the input.

Artifact-audited entries use a separate versioned namespace; older cached
extractions are left untouched. Before publication, the tool records actual
serialized byte lengths and SHA-256 digests for the extraction manifest and
derived B-rep/mesh files. It checks those pins on each warm read and rebuilds
corrupt or missing entries under the same lock. Geometry IDs are not artifact
checksums. A source-bearing worker must emit both derived artifacts for every
part definition; older compatible workers without source metadata only attest
the files they emitted.

The audit is streamed with a 64 KiB buffer, at most 40,001 artifacts and 16 GiB
of total artifact bytes. The extraction manifest itself is limited to 256 MiB
before JSON parsing; the worker defaults to 20,000 definitions and 200,000
instances. Exceptionally verbose larger manifests fail closed rather than
allocating from an unbounded or sparse cache file. It honors the comparison deadline. A read error or
expired deadline does not invalidate a previously published entry. An
over-limit or unverifiable extraction is not used. This detects corruption
under the trusted-local-cache assumption; it is not a signature system.
