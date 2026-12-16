# Demo site: "What changed in my CAD?"

A static page that shows what datum finds between two revisions of a STEP assembly. Static files only, no server, $0 to host.

- **Samples**: three real revision pairs from open-hardware repositories, computed ahead of time with the full tool (`datum diff`, exact geometry) and committed in `public/samples/`.
- **Your own files**: two dropped STEP files are read in the browser with Open CASCADE compiled to WebAssembly ([occt-import-js](https://github.com/kovacsv/occt-import-js)) and compared as meshes. Nothing is uploaded. This mode is approximate, and the page says what it cannot see.

Vite, TypeScript and three.js; no framework. The first screen is the 3D result of the Stealthburner sample with one line per kind of change; everything else (notes, BOM, attribution, limits, command line) sits behind collapsed sections.

## Run it

```bash
cd site
npm ci
npm run dev        # http://localhost:5173
npm run build      # dist/, about 15 MB, 7.6 MB of it the WebAssembly reader
npm run preview    # serves dist/
```

`npm run build` copies occt-import-js from `node_modules` into `public/vendor/` and `media/preview.png` into `public/media/` (neither committed), and type-checks.

The build uses relative paths, so the same `dist/` works under `/datum/` on GitHub Pages or at the root of another static host. The only absolute URL is the one in the link-preview tags (`og:image` needs one). It is a single constant in `vite.config.ts`, set to the Vercel deployment (https://datum-diff.vercel.app/, built from `main`), and overridden by `SITE_URL`:

```bash
SITE_URL=https://leo-zh9.github.io/datum/ npm run build
```

A sample opens from its link: `#sample=stealthburner-cw2`, `#sample=jubilee-groovemount`, `#sample=doomcube-frame`. "Copy link" in the panel copies it.

## Samples

`scripts/build-samples.sh` rebuilds `public/samples/` with the real pipeline. It needs `make setup` at the repo root and the STEP pairs fetched by `datasets/fetch.py` into `.data/datasets/`.

```bash
site/scripts/build-samples.sh                     # all samples in scripts/samples.json
site/scripts/build-samples.sh stealthburner-cw2   # one
```

For each pair it:
1. runs `datum diff -format json base.step head.step` (the Jubilee pair takes about 7 minutes: exact geometry checks);
2. reads the extraction that run left in the cache, `$DATUM_CACHE/extract/<version>/<sha256 of file>/`, where `<version>` is the first 12 hex digits of the SHA-256 of `datum-geom version`'s last line, the same key the Go runner uses;
3. composes world transforms down the definition graph from the root, as `services/api/internal/graph` does;
4. packs every distinct mesh once (by geometry hash) into `geometry.bin`: float32 positions, 16- or 32-bit indices, no normals. The cached meshes (0.1 mm deflection) come to 6.4 MB for all three samples, under budget, so nothing is re-tessellated;
5. writes `scene.json` (part occurrences of both sides with world transforms), `report.json` (the report without match internals, each change annotated with the occurrences it covers) and `src/sample-index.json` (text, attribution and counts; the text is in `scripts/samples.json`, the attribution comes from `datasets/manifest.json`). The index is bundled into the page script, so the default sample's heading is there on first paint.

When the exporter moved the whole model, the report gives the translation and angle; `build_samples.py` recovers the full transform from the matched parts so the 3D view can draw the new revision in the old one's frame.

Only pairs whose licence allows redistribution are on the page: Stealthburner and DoomCube (GPL-3.0), Jubilee (CC-BY-4.0). The VzBoT pairs are CC-BY-NC and stay out; `build_index.py` refuses any licence not on its list.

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

## Publish it

The workflow `.github/workflows/site.yml` builds the site on every push to `main` that touches `site/`, and deploys it to GitHub Pages only when Pages is turned on with GitHub Actions as its source. Until then the build runs and the deploy job is skipped.

GitHub Pages on a **private** repository needs a paid plan (Pro, Team or Enterprise). `Leo-Zh9/datum` is private today. There are two free routes.

### Option A (recommended): make `Leo-Zh9/datum` public

Recommended because the workflow is already in place, every push updates the site, and the page's repository link becomes real. Before you do it, check the history for anything private: everything ever committed becomes readable.

1. Push `main` with the site commits.
2. Open https://github.com/Leo-Zh9/datum/settings, scroll to **Danger Zone**, click **Change visibility** → **Change to public**, and click through the confirmation dialogs (GitHub may ask you to type `Leo-Zh9/datum` and to re-authenticate). The label next to the repository name changes from "Private" to "Public".
3. Open https://github.com/Leo-Zh9/datum/settings/pages. Under **Build and deployment** → **Source**, choose **GitHub Actions** (not "Deploy from a branch"). There is nothing to save; the choice applies at once.
4. Open https://github.com/Leo-Zh9/datum/actions/workflows/site.yml, click **Run workflow** → branch `main` → **Run workflow**. When both jobs are green, the deploy job shows the URL: https://leo-zh9.github.io/datum/
5. Point the page's repository links at the repo. Done: they link to `https://github.com/Leo-Zh9/datum`.

If step 4's deploy job is skipped, the build log says "Pages is off, or its source is not GitHub Actions": step 3 did not take.

### Option B: a separate public repository with only the built site

Keeps `datum` private. Each update is a manual rebuild and push.

1. Open https://github.com/new. Owner `Leo-Zh9`, name `datum-demo`, **Public**, no README, no licence → **Create repository**.
2. Build and push the site:
   ```bash
   cd /Users/leozhang/datum/site && npm ci && npm run build
   cd dist && git init -b main && git add -A && git commit -m "publish site"
   git remote add origin https://github.com/Leo-Zh9/datum-demo.git && git push -u origin main
   ```
3. Open https://github.com/Leo-Zh9/datum-demo/settings/pages. **Source**: **Deploy from a branch**; **Branch**: `main`, folder `/ (root)` → **Save**. After a minute the page shows "Your site is live at https://leo-zh9.github.io/datum-demo/".
4. Delete `site/dist/.git` afterwards if you do not want to keep that clone.

The build uses relative paths, so it works at either URL without changes.

## Licences

- three.js 0.187.0: MIT, bundled.
- occt-import-js 0.0.23: LGPL-2.1; Open CASCADE: LGPL-2.1 with its exception. Served unmodified as separate files in `vendor/occt-import-js/` with both licence texts, and loaded at run time, so they can be replaced. Source: https://github.com/kovacsv/occt-import-js
- Build tools (Vite, Rolldown, TypeScript, Lightning CSS): not shipped.
- Sample models: their projects' licences, shown and linked next to each sample with the repository and both commit hashes.

## Files

- `index.html`, `src/`: the page. `src/approx/` is the in-browser diff; `public/parse-worker.js` reads one STEP file per Web Worker.
- `scripts/build-samples.sh`, `build_samples.py`, `build_index.py`, `samples.json`: sample data.
- `scripts/eval-fixtures.ts`: the in-browser mode against the controlled fixtures.
- `screenshots/`: the first version of the page on a desktop and a phone.
- `review/`: before and after screenshots of the redesign, and the drafts for the X post.
- `media/`: `preview.png`, the 1200x630 link-preview still (also `og:image`), and `demo.mp4`, a 25 s screen recording.
