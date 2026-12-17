# Datum web demo

The [Datum site](https://datum-diff.vercel.app/) serves one static reviewer at `/` and `/compare/`.

- **Samples**: real revision pairs from open-hardware repositories, computed ahead of time with the full tool (`datum diff`, exact geometry) and committed in `public/samples/`. `/compare/?sample=<name>` opens one. The default is `jubilee-groovemount`.
- **Your files**: two STEP files are read in the browser with Open CASCADE compiled to WebAssembly ([occt-import-js](https://github.com/kovacsv/occt-import-js)) and compared as meshes. Nothing is uploaded. This mode is approximate, and the page says what it cannot see. `/compare/?files=1` opens the file dialog.

Next.js (App Router, `output: "export"`), React, TypeScript, Tailwind CSS 4, React Three Fiber and drei for the 3D view, TanStack Table for the tables, Geist through `next/font`. Versions are pinned in `package.json`.

## Run it

```bash
cd site
npm ci
npm run dev          # http://localhost:3000
npm run build        # out/, about 19 MB, 7.6 MB of it the WebAssembly reader
npx tsc --noEmit
python3 -m http.server -d out 4173   # serve the build
```

`npm run vendor` (run by `dev` and `build`) copies occt-import-js and `scripts/parse-worker.js` into `public/vendor/occt-import-js-<version>-<hash>/` and the link-preview still into `public/media/` (neither committed). The directory name carries a hash of the five files and is written to `src/lib/vendor.json`, so a new reader or worker is a new URL and `vercel.json` can let browsers cache that directory for a year.

### Where it is served

- **Vercel** (production), project Root Directory `site`. `vercel.json` sets the framework, `npm ci`, `npm run build`, the `out` directory and the cache header for `/vendor/`.
- **GitHub Pages**, under `/datum/`: `.github/workflows/site.yml` builds with `NEXT_PUBLIC_BASE_PATH=/datum`, checks that `out/` stays under 28 MB and deploys it when Pages is turned on with "GitHub Actions" as its source; otherwise the deploy job is skipped. Next adds the base path to page links and assets; `src/lib/paths.ts` adds it to fetched samples, the worker and plain links.

The canonical URL and `og:image` always point at https://datum-diff.vercel.app/ (`src/lib/site.ts`, `src/app/layout.tsx`).

## Pages and code

- `src/app/page.tsx` renders the reviewer with a short introduction. GitHub setup provides a workflow with a return link from the job summary to the file picker.
- `src/app/compare/page.tsx` → `src/components/app/CompareApp.tsx`: the app. `Viewer3D.tsx` (loaded with `next/dynamic`, so three.js is not in any page's first load), `ChangeList.tsx`, `BomPanel.tsx`, `AboutPanel.tsx`, `FilesDialog.tsx`.
- `src/data.ts`: loads a sample, or reads two files in Web Workers (one per file) and runs `src/approx/`, the in-browser diff.
- `src/lib/rows.ts`: turns change records into table rows (part, assembly, volume, faces, moved by).
- `src/app/globals.css`: the Tailwind theme: colours, the type scale and the spacing step.

## Samples

`scripts/build-samples.sh` rebuilds `public/samples/` with the real pipeline. It needs `make setup` at the repo root and the STEP pairs fetched by `datasets/fetch.py` into `.data/datasets/`.

To add a sample:
1. Add its line to `scripts/samples.json` (name as in `datasets/manifest.json`, label, title, summary, hook, optional story, issue and focus part). Choose featured models in `src/lib/samples.ts`.
2. Run `site/scripts/build-samples.sh <name>`. It writes `public/samples/<name>/` and regenerates `src/sample-index.json`, which the sample switcher and the footer credits read.

To drop one, remove its line and its directory and run `python3 site/scripts/build_index.py site/scripts/samples.json datasets/manifest.json site/public/samples site/src/sample-index.json`.

For each pair the script:
1. runs `datum diff -format json base.step head.step` (the Jubilee pair takes about 7 minutes: exact geometry checks);
2. reads the extraction that run left in the cache, `$DATUM_CACHE/extract/<version>/<sha256 of file>/`, where `<version>` is the first 12 hex digits of the SHA-256 of `datum-geom version`'s last line, the same key the Go runner uses;
3. composes world transforms down the definition graph from the root, as `services/api/internal/graph` does;
4. packs every distinct mesh once (by geometry hash) into `geometry.bin`: float32 positions, 16- or 32-bit indices, no normals. The cached meshes are 0.1 mm deflection, so nothing is re-tessellated;
5. writes `scene.json` (part occurrences of both sides with world transforms), `report.json` (the report without match internals, each change annotated with the occurrences it covers) and `src/sample-index.json` (text, attribution and counts; the text is in `scripts/samples.json`, the attribution comes from `datasets/manifest.json`). The index is bundled into the pages, so sample cards and the default sample's heading are in the HTML.

When the exporter moved the whole model, the report gives the translation and angle; `build_samples.py` recovers the full transform from the matched parts so the 3D view can draw the new revision in the old one's frame.

Only pairs whose licence allows redistribution are on the page; `build_index.py` refuses any licence not on its list (GPL-3.0, CC-BY-4.0). The VzBoT pairs are CC-BY-NC and stay out.

## How good is the in-browser mode

`npm run eval` runs the same code under Node on `fixtures/controlled/*` and prints its findings next to `truth.json`. On the 18 controlled pairs:

| Pair | Truth | In-browser result |
|---|---|---|
| c01, c02, c03 re-exports (AP214, AP242, all B-splines) | no change | no change |
| c04 rail longer, c05 extra hole | geometry changed | geometry changed (both carriage plates / rails) |
| c06 bearing removed, c07 screw added | removed / added | same (c06 shows 2 removed: the carriage is used twice) |
| c08 carriage moved, c09 motor turned | one placement moved | every part under it reported as moved (15 and 12 parts) |
| c10 screw renamed | metadata | 12 renames, no false moves or quantity changes |
| c11 screw moved into the leg assembly | re-parented | moved and re-parented, plus 3 more added (it now sits in all 4 legs) |
| c12 names anonymised, foot pad resized | renames + geometry | renames + geometry changed foot pads |
| c13 combined (motor, rail, leg, chain) | 4 changes | all 4 |
| c14 rail pushed 5 mm | moved | moved |
| c15 bracket mirrored | geometry changed | **moved** (a mirror image has the same mass properties) |
| c16 hole shifted 2 mm | geometry changed | **missed** (below the mesh tolerances) |
| d01 identical bearings swapped | moved (unknowable) | no change, as `datum diff` |
| d02 bearing removed, twin moved | removed + moved | removed, as `datum diff` |

On the real pairs (`.data/datasets`, same code under Node):
- Stealthburner: finds the latch, main body, guidler A and B and cable cover changes and the 192 mm model shift. The thumb screw shows as removed, with two unnamed solids added, instead of changed; the drive gear sub-assembly shows as 12 small part moves where `datum diff` reports one.
- Jubilee: finds the screws, inserts and fan shroud solids that moved, and also lists a heater block that `datum diff` does not; it misses the wedge plate itself (turned 180° in place, so its mass properties do not change).
- DoomCube: the BOM by geometry agrees on the additions (2020-280 extrusions 0 → 2, 2020-420 +2, the new screws); where screw counts changed it reports screws removed and added rather than pairing them.

## Licences

- three.js 0.187.0, React Three Fiber, drei, React, Next.js, TanStack Table: MIT, bundled. Geist: OFL-1.1, self-hosted.
- occt-import-js 0.0.23: LGPL-2.1; Open CASCADE: LGPL-2.1 with its exception. Served unmodified as separate files in `vendor/occt-import-js-<version>-<hash>/` with both licence texts, and loaded at run time, so they can be replaced. Source: https://github.com/kovacsv/occt-import-js
- Build tools (TypeScript, Tailwind, PostCSS): not shipped.
- Sample models: their projects' licences, shown and linked next to each sample with the repository and both commit hashes.

## Other files

- `scripts/eval-fixtures.ts`: the in-browser mode against the controlled fixtures (`npm run eval`).
- `screenshots/`: the first version of the page on a desktop and a phone.
- `review/`: screenshots of each redesign (`v2-*` is this one) and the drafts for the X post.
- `social/review.mp4` and `social/review.vtt` are the 38-second video and captions for the owner's X/Twitter post. They are kept outside `public/` and are not shipped by the website build.
- `media/preview.png` is the social preview image.
- `media/demo.mp4` and `media/demo-preview.png` document the earlier 32-second tour of three sample assemblies.

## Visibility

Selecting a change targets its placements. Selecting a mesh or a Parts row targets one placement. The public sample switcher contains real hardware revisions only. Jubilee, Stealthburner and Voron Tap are featured. Old sample URLs remain available. The designed gantry remains source material for the social film.

The Parts tab filters by name, path, visibility or change status. Hide, Show and Isolate work on all matching placements. Undo restores up to 30 previous views. The report and BOM are independent of visibility.

Copy link preserves the selection, camera, visibility and layout. Public sample links identify both revisions. Local comparison links put SHA-256 fingerprints, view state and an optional GitHub discussion URL in the fragment. Recipients must supply the same files in the same order. View links contain no CAD files or review decisions.

Review decisions are saved in this browser for each revision pair. When a local comparison starts with the previous head file, Report lists the part names flagged for investigation on that revision. Acceptances never carry forward. Use the Markdown or JSON export to share decisions with teammates.

Each public sample includes the complete design licence in `LICENSE.txt` and source locations in `SOURCE.txt`. The designed gantry also includes both source STEP files. `build_index.py` regenerates these notices.
