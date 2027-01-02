# Site

The [homepage](https://compair3d.vercel.app/) introduces Compair with a before-and-after example. [Studio](https://compair3d.vercel.app/studio/) is the viewer for samples, local files and public pull requests. Local files stay on the device.

The samples are Satellite Circuit (the default), RC Race Car, Blade Server and Bionic Hand. Their reports come from the comparison that runs in the browser and are stored in `public/samples/`. The earlier samples, with reports from the exact STEP pipeline, open only from a link. The three gantry versions among them are made in the browser from one designed pair.

## Development

The [development guide](../docs/development.md#site) has the setup and the checks. To serve the static export, run `python3 -m http.server 4173 --directory out` from `site/`.

The homepage draws both revisions of the [Jubilee extruder](https://github.com/machineagency/jubilee) by Joshua Vasquez ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) from one display mesh, with its own materials and the hotend fan highlighted. `node scripts/build-hero.mjs` rebuilds it from the sample. With the site running, `node scripts/capture-hero.mjs` saves the two still images shown while it loads, and `node scripts/capture-review.mjs` takes the picture of the main README.

### Test on public files

- `node scripts/scorecard/run.mjs OUT` compares public files with known changes in the page and records what it says, with a picture.
- `node scripts/scorecard/table.mjs NAME OUT` compares that with `scripts/scorecard/pairs.json`, which names the source, the license and the real change of each pair. The files are downloaded for the run and are not in this repository.
- `python scripts/scorecard/made.py FOLDER` makes 710 more pairs: small edits, parts that were only exported another way, and chip packages. Both scripts take them with `--made FOLDER`. `broken.py FOLDER` makes damaged, hostile and huge files in the same way.
- `--files` compares each of the 300 public files in `files.json` with itself. `pick_files.py --check` draws the same 300 again. It needs the packages of `workers/geometry`.

## Where things are

- `src/components/studio/`: Studio.
- `src/data.ts`: loads samples, or sends local files to a worker that can be cancelled.
- `src/lib/githubPreview.ts`: validates public GitHub preview links, lists the files of a pull request with api.github.com and fetches the chosen pair from raw.githubusercontent.com, or media.githubusercontent.com for Git LFS, without credentials.
- `scripts/parse-worker.ts`: runs the comparison away from the interface.
- `src/formats/`: model readers, units, surface sampling, robot and drawing comparisons. `scripts/review.mjs` uses the same engine.
- `src/approx/`: pairs parts and classifies changes of geometry, placement, hierarchy and quantity.
- `src/lib/site.ts`: the name and the addresses of the product.

The [browser evaluation](../docs/browser-evaluation.md) covers controlled fixtures and known limits. `npm run eval` runs the controlled set again.

## Page views

`src/lib/analytics.ts` counts page views with [Vercel Web Analytics](https://vercel.com/docs/analytics), only on compair3d.vercel.app. It lists every page name that can be sent.

- A page is a state with its own address, such as a sample or a pull request. It counts when it starts to open, even if loading fails, and twice in a row counts once.
- Your own files count once the comparison succeeds. Clicks and windows are not counted. Finished comparisons have their own [counter](#comparisons).
- Queries, fragments, file names and repository names are not sent. Of the referring address only the site is sent. No cookies are set.

## Comparisons

The site counts finished comparisons by kind (`own-files`, `sample` or `pull-request`) and UTC day. Runs of the Action (`action`) and of `compair diff`, `git`, `reprint`, `analyze` and `review.mjs` (`command-line`) are added to the same counter. It stores only that and a number, in the Redis hash `usage` with fields such as `2026-12-30 sample`.

- **Counted on the site:** a comparison that has finished and is shown, once per browser tab and day, after the first click, scroll or key press on the page. A sample, also the one that Studio opens by itself, counts after an action on the model or its list of changes. Several revisions compared together are one. Other units or settings do not make it a new one.
- **Counted elsewhere:** every run of the Action that finishes its review, once however many files it has, and every finished run on the command line. Only the one word is sent. `DO_NOT_TRACK=1` turns it off. Tests and the GitHub Actions of this repository do not count, but your own runs of the tools do, unless you set it. Older versions send nothing, also the Action at a commit from before the counter.
- **Filtered out on the site:** known bots, headless browsers, more than 10 counts a minute from one address, visits without an action on the page, and other addresses of the site, previews and localhost. The address is held only in the memory of the function. From the Action and the command line it takes 60 a minute from one address. No counter can prove that a visitor is a person, and anyone can send a false run.

The function that counts is in `api/`, because the static export of Next.js has no route for POST. Vercel serves `site/api` beside the export.

It does nothing until an Upstash Redis store is connected to the project under Storage in the Vercel dashboard. Connect it for Production only.

To read the numbers, run this from `site/`, linked with the Vercel CLI and with `gh` signed in. It also lists the public repositories that use the Action. If the variables of the store are marked Sensitive, the script cannot read them.

```sh
vercel env run -e production -- node scripts/usage.mjs
```

Or open the store under Storage in the Vercel dashboard and look at the hash `usage`. Upstash [deletes a free database](https://upstash.com/docs/redis/help/faq) after about 30 days without requests. It sends warnings first and keeps a backup that can be restored.

## Assets and deployment

`npm run vendor` bundles the worker and copies the unmodified occt-import-js, dwgdxf, rhino3dm and web-ifc readers, WASM and license files into a directory named by a content hash. The manifest is `src/lib/vendor.json`. A change of the reader or the worker gives a new URL.

[Deployment](../docs/development.md#deployment) is described in the development guide. The canonical URL is https://compair3d.vercel.app/.

## Change the logo

1. Replace `media/mark.svg`, the logo at small sizes: in the header, on the browser tab and in the pull request comment. It needs a `viewBox` and can have any proportions. Draw it in `currentColor`, because it appears in white on black. It has to be clear at 16 px.
2. For pictures from about 150 px you can add `media/hero.svg`, a version with more detail. Without it, `mark.svg` is used.
3. Run `node scripts/build-logo.mjs`, also after a change of the name. It writes `src/components/logo.json` for the header, `src/app/icon.svg` for the tab and the comment, and `media/preview.png`, 1200 x 630, for link previews. Commit these too.
4. Take the picture in `docs/screenshots/review.png` again, because it shows the header.

## Maintain the samples

The samples in the menu come from `scripts/file-samples.json`, which names two public files for each. To add one:

1. Add it to that file. Save its license text with the owner's copyright line in `licenses/` under the name of the sample. Without an owner's line, as for GPL, one text under the name of the license is enough. The script stops when there is none.
2. Run `node scripts/build-file-samples.ts <name>` from `site/`. It fetches both STEP files, compares them as Studio does and writes the sample. For a `.7z` archive, as of the RC Race Car, it stops and says where to put the unpacked file.
3. List it in `src/components/studio/studioSamples.ts` and in `src/lib/analytics.ts`. The first in the list opens by itself, and `DEFAULT_SAMPLE` in `src/lib/site.ts` is the one that the homepage and the documentation link to.

### Earlier samples

These use the exact STEP pipeline. Run these commands from the repository root.

1. Add the sample to `site/scripts/samples.json` and its revision pair to `datasets/manifest.json`.
2. Set up the [exact STEP tools](../docs/development.md#exact-step-tools).
3. Run `make samples`, or `site/scripts/build-samples.sh <name>` for one. It fetches the source files and writes geometry, change reports, source notices and licenses.
4. List the sample in `site/src/components/studio/studioSamples.ts` and in `site/src/lib/analytics.ts`.

A Go test rebuilds every report except the one of the demo gantry, and fails when a result changed. To update the reports:

1. Run `make samples`. If it was stopped, start it again: it goes on where it was.
2. In a pull request from a fork, take back the gantry with `git checkout site/public/samples/gantry-review` and do not add `gantry-review.json.gz`. The pull request guard refuses its part names, because the tests use them too.
3. Read what changed in the reports. Correct the texts in `site/scripts/samples.json`, then run the command for the index below. It copies them.
4. Correct what repeats a number: `src/components/Revision.tsx` on the homepage, `scripts/check-review.mjs`, `scripts/visibility.test.mjs` and the picture `docs/screenshots/review.png`.

The test needs no CAD kernel: `services/api/internal/sample/testdata` keeps what the kernel answered about the parts of each sample, under the licence of its design (`SOURCE.txt` beside the sample). Every file names the versions of the algorithms that made it: `gzip -cd NAME.json.gz | head -c 100`. The kernel is asked again only when its algorithms changed, which can take an hour for all samples.

`geometry.bin` holds the shared meshes. `scene.json` links occurrences to meshes. `report.json` maps changes to occurrences. `src/sample-index.json` holds the texts and the source of each sample.

To remove a sample, remove its configuration, its directory and its file in `testdata`, take it off the list in Studio, then make the index again:

```sh
python3 site/scripts/build_index.py site/scripts/samples.json datasets/manifest.json site/public/samples site/src/sample-index.json
```

Publish only samples whose licenses allow redistribution. The public hardware samples are CC-BY-4.0, CC-BY-SA-4.0, CERN-OHL-1.2, GPL-3.0 or MIT. The generated gantry has the repository's MIT license. Source notices and full license texts stay beside each sample.

## Licenses

Three.js, the React libraries, Next.js, fflate and @vercel/analytics use MIT licenses. LinkeDOM and saxes use ISC, and Geist uses OFL-1.1. occt-import-js and Open CASCADE use LGPL-2.1 with the kernel's exception. dwgdxf is MIT and holds acadrust (MPL-2.0). rhino3dm is MIT and holds openNURBS, zlib, Draco (Apache-2.0) and libuuid (BSD). web-ifc is MPL-2.0 and holds Manifold, GLM and other permissively licensed libraries. Reader and bundled dependency notices are included in the vendor directory. Sample designs retain their upstream licenses.
