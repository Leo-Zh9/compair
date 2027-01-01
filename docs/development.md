# Development

## Site

`site/` is a static Next.js app. It needs Node 24.

```sh
cd site
npm ci
npm run dev
```

Open http://localhost:3000. Before committing, run:

```sh
npm run typecheck
npm test
npm run build
```

For the browser checks, keep the site running and use another terminal:

```sh
npx playwright install chromium
npm run test:browser
```

Set `BASE` to check another URL, and `CHROMIUM_EXECUTABLE_PATH` to use an installed Chromium. `ONLY=studioRecent` runs one check, and `ONLY=studioRecent,checkDocs` runs two; a wrong name lists them all. Checks that fail are listed at the end, with pictures of their pages in `site/failed/`.

The build writes `site/out/`. The [site guide](../site/README.md) covers assets and samples.

## Exact STEP tools

To only use the command, follow [local STEP comparison](integrations/step-cli.md). To work on it, install Go 1.27.5, Python 3.12 and uv, then:

```sh
make setup
services/api/bin/compair diff old.step new.step
services/api/bin/compair analyze -exhaustive assembly.step
```

| Command | What it does |
| --- | --- |
| `make test` | Go and Python checks |
| `make samples` | Rebuild the earlier samples with the exact STEP engine. For those in the menu see the [site guide](../site/README.md) |
| `make datasets` | Fetch the public revision pairs |
| `make fixtures` | Rebuild the controlled cases, needs FreeCAD. The Makefile looks for the macOS app. Elsewhere add `FREECAD=freecadcmd` |
| `make workloads` | Build the benchmark assemblies, needs FreeCAD |
| `make bench-a`, `make bench-c` | Run the matching and interference benchmarks. `bench-c` needs FreeCAD. They write into `results/`, so do not commit those files |

Benchmarks B, D and E ran on the [self-hosted workbench](architecture.md#removed-self-hosted-workbench), which was removed. See the [benchmark summary](benchmarks.md), [protocol](evaluation.md) and [raw results](../results/README.md).

## Check released prints

```sh
services/api/bin/compair reprint -stl STLs BASE HEAD CAD/assembly.step
```

`reprint` finds the released STL files that may belong to changed STEP parts, with the evidence for each. `-report FILE` reuses the JSON report that `compair git` or `compair diff` wrote for the same files with `-json-output`. `compair prints` and `compair reprint -prints` do the same in two steps, and only the first one needs the repository. The Action uses these. See a [report from Clockwork2](../results/real/stealthburner-cw2-reprint.md).

Add `-json-output shortlist.json` before the revisions or files to also write `compair.print-shortlist/1`:

- Its records separate measured matches, mirrors, measured non-matches, candidates by size only, missing or unproven correspondence, and unfinished checks. They are advice, not proof that a print is safe or unnecessary.
- It names Git commits and blobs where available, report digests, and the SHA-256 and length of the STEP and STL files it read, up to 512 MiB in total.
- A Git blob can be an LFS pointer, and a cached descriptor does not prove which file it came from. Staged manifests and supplied reports are not verified. Local files are read when the output is written.
- A failed command writes no new shortlist. Do not use an earlier one after a nonzero exit.

The [frozen benchmark](print-shortlist-benchmark.md) records the source cases and the limits of the matcher.

## Extraction cache

The STEP tools keep extracted geometry in `COMPAIR_CACHE`, or in the user cache directory of the system. Keep it on a trusted local disk, outside the repository under review and away from untrusted jobs. It holds geometry derived from your CAD files, so do not publish it or upload it as a workflow cache. Remove it only when no comparison is running.

- Comparisons of the same source and worker version share one extraction, under a file lock. The result is published only when it is complete, so a failed or stopped worker cannot replace a valid entry. Lock files stay.
- The byte length and SHA-256 of the manifest and of every B-rep and mesh are recorded and checked on each read. A corrupt or missing entry is rebuilt. A read error or an expired deadline does not invalidate an entry.
- Limits: 40,001 artifacts, 16 GiB in total and 256 MiB for the manifest. The worker allows 20,000 definitions and 200,000 instances. An extraction over a limit, or one that cannot be verified, is not used.
- This detects corruption in a trusted cache. It is not a signature.

## Deployment

Vercel publishes `site/` from a chosen commit of `main`. A merge alone does not publish it.
