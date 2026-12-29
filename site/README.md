# Public reviewer

The [Compair homepage](https://compair-cad.vercel.app/) introduces the product with a before-and-after example, file guide and GitHub setup. The [reviewer](https://compair-cad.vercel.app/studio/) handles samples, shared reviews and local files. Local files stay on the device. Public examples are precomputed from licensed hardware revisions.

The sample switcher features Jubilee, Stealthburner and Voron Tap. Jubilee is the default. Studio's samples also include an authored URDF arm pair, which opens in the two-file reader. See the [format guide](../docs/formats.md) for supported inputs and limits.

The two homepage renders and interactive meshes use the same [Jubilee extruder](https://github.com/machineagency/jubilee) revisions as the sample, with custom materials and the hotend fan highlighted. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The homepage draws the sample’s two revisions from one display mesh. Run `node scripts/build-hero.mjs` to rebuild it from the public sample. The two still images shown while it loads are captures of the viewer: with the site running, `node scripts/capture-hero.mjs` saves them again. The reviewer uses the original sample meshes and report.

## Development

Use Node 24.

```sh
cd site
npm ci
npm run dev
npm run typecheck
npm test
npm run build
```

The static export is in `site/out/`, currently about 20 MB. To serve it locally, run `python3 -m http.server 4173 --directory out` from `site/`.

With the site running, `npm run test:browser` checks the review workflow. Set `BASE` for another server and `CHROMIUM_EXECUTABLE_PATH` for an existing browser. See [development](../docs/development.md) for browser installation.

`node scripts/scorecard/run.mjs OUT` compares public files with known changes in the same page and writes down what it says, with a picture. `node scripts/scorecard/table.mjs NAME OUT` holds that against `scripts/scorecard/pairs.json`, which names the source, the license and the real change of each pair. The files are downloaded for the run and are not part of this repository. `python scripts/scorecard/made.py FOLDER` makes 710 more pairs: small edits, parts that were only exported another way, and chip packages. Both scripts take them with `--made FOLDER`. `broken.py FOLDER` makes damaged, hostile and huge files in the same way. With `--files` each of the 300 public files in `files.json` is compared with itself. `pick_files.py --check` draws the same 300 again. It needs the packages of `workers/geometry`.

## Comparison paths

- `src/lib/githubPreview.ts` validates public GitHub preview links and fetches the selected revision pair from raw.githubusercontent.com without credentials.
- `src/data.ts` loads public samples or sends two local files to a cancellable worker.
- `scripts/parse-worker.ts` runs the local comparison away from the interface.
- `src/formats/` contains model readers, units, surface sampling, robot and drawing comparisons. The browser and `scripts/review.mjs` share this engine.
- `src/approx/` pairs tessellated parts and classifies geometry, placement, hierarchy and quantity changes.
- Public sample reports use the Go and Python exact STEP pipeline and are stored in `public/samples/`.

The [browser evaluation](../docs/browser-evaluation.md) covers controlled fixtures and known comparison limits. `npm run eval` reruns the controlled set with the current engine.

## Interface

`CompareApp.tsx` owns files, selections, review state, visibility and view links. `Viewer3D.tsx` renders the revisions and supports orbit, wipe, overlay and side-by-side modes. The Changes, Parts, BOM and Report tabs share the selected occurrences. BOM appears when quantity data is available.

Hide, Show and Isolate affect the view. Undo restores up to 30 views. Reports, quantities and review decisions remain independent of visibility.

View links preserve the camera, selection, visibility, comparison settings and an optional GitHub discussion. Local links contain file fingerprints in the URL fragment. Recipients supply both original files in the same order. Markdown and JSON exports include review decisions.

Decisions stay in browser storage for the revision pair. A later comparison can show part names previously flagged for investigation. Acceptance does not carry forward.

## Page views

`src/lib/analytics.ts` counts page views with [Vercel Web Analytics](https://vercel.com/docs/analytics), on compair-cad.vercel.app and the two earlier addresses in `src/lib/site.ts` only. It lists every page name that can be sent. A state of the site is a page only if it has its own address in the address bar, for example a sample or a pull request. The one exception is the robot arm example, which counts as a sample. The workbench at /studio/, with the drawing and robot reader that it opens, has names that start with /studio/. A comparison counts as your own files once it succeeds. Clicks and windows are not counted. A sample or pull request counts when it starts to open, even if loading then fails, and the same page twice in a row counts once. Queries, fragments, file names and repository names are never sent. Of the referring address only the site is sent. No cookies are set.

## Assets and deployment

`npm run vendor` bundles the worker and copies the unmodified occt-import-js reader, WASM and license files into a directory named by a content hash. The manifest is `src/lib/vendor.json`. A reader or worker change produces a new URL.

Vercel publishes `site/` from a chosen commit of `main`, not at every merge. The GitHub Pages workflow builds with `NEXT_PUBLIC_BASE_PATH=/compair` and enforces a 28 MB size limit. The production canonical URL is https://compair-cad.vercel.app/. The earlier address, datum-diff.vercel.app, shows the same site, because older links and comments use it.

The name of the product is in `src/lib/site.ts`.

The UI uses React, TypeScript, Next.js, Tailwind, React Three Fiber, drei and Three.js. Dependency versions are pinned in `package.json`.

## Change the logo

1. Replace `media/mark.svg`, the logo at small sizes: in the header, on the browser tab and in the pull request comment. It needs a `viewBox` and can have any proportions. Draw it in `currentColor`, because it appears in white on black. It has to be clear at 16 px.
2. Replace `media/hero.svg`, a version with more detail for pictures from about 150 px. Without this file, `mark.svg` takes its place.
3. Run `node scripts/build-logo.mjs`. It writes `src/components/logo.json` for the header, `src/app/icon.svg` for the tab and the comment, and `media/preview.png`, 1200 x 630, for link previews. Commit these too. Run it after a change of the name as well.
4. Take the picture in `docs/screenshots/review.png` again, because it shows the header.

## Maintain public samples

Run these commands from the repository root.

1. Add the sample to `site/scripts/samples.json` and the source revision pair to `datasets/manifest.json`.
2. Set up the exact STEP pipeline as described in [development](../docs/development.md).
3. Run `make samples`, or `site/scripts/build-samples.sh <name>` for one. It fetches the source files and writes geometry, occurrence metadata, change reports, source notices and licenses.
4. Choose featured samples in `site/src/lib/samples.ts`. Set the default in `site/src/lib/site.ts`.

A Go test makes every report except that of the demo gantry again and fails when the engine now says something else. Then renew them:

1. Run `make samples`. If it was stopped, start it again: it goes on where it was.
2. On a `work/` branch, take back the gantry with `git checkout site/public/samples/gantry-review` and do not add `gantry-review.json.gz`. The check of the pull request refuses its part names, so a person brings it in.
3. Read what changed in the reports. Correct the texts in `site/scripts/samples.json`, then run the command for the index below. It copies them.
4. Correct what repeats a number: `src/components/Revision.tsx` on the homepage, `review/demo.md`, `scripts/check-review.mjs`, `scripts/visibility.test.mjs` and the picture `docs/screenshots/review.png`.

The test needs no CAD kernel: `services/api/internal/sample/testdata` keeps what the kernel answered about the parts of each sample, under the licence of its design (`SOURCE.txt` beside the sample). Every file names the versions of the algorithms that made it: `gzip -cd NAME.json.gz | head -c 100`. The kernel is asked again only when its algorithms changed, which can take an hour for all samples.

The packer composes occurrence transforms and writes shared meshes into `geometry.bin`. `scene.json` links occurrences to meshes. `report.json` maps changes to their affected occurrences. `src/sample-index.json` supplies sample copy and source attribution.

To remove a sample, remove its configuration, its directory and its file in `testdata`, update the featured list if needed, then regenerate the index.

```sh
python3 site/scripts/build_index.py site/scripts/samples.json datasets/manifest.json site/public/samples site/src/sample-index.json
```

Publish only samples whose licenses allow redistribution. Public hardware samples carry GPL-3.0 or CC-BY-4.0 attribution. The generated gantry carries the repository's MIT license. Source notices and full license texts stay beside each sample.

## Media and licenses

`social/review.mp4` and `social/review.vtt` document an earlier interface and are excluded from the build. Production sources are in `scripts/demo/`. New social films should capture the current reviewer.

Three.js, the React libraries, Next.js, fflate and @vercel/analytics use MIT licenses. LinkeDOM and saxes use ISC, and Geist uses OFL-1.1. occt-import-js and Open CASCADE use LGPL-2.1 with the kernel's exception. Reader and bundled dependency notices are included in the vendor directory. Sample designs retain their upstream licenses.
