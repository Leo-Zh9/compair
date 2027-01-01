// Copies the STEP reader into public/vendor/<dir>/ before every dev run and build:
// occt-import-js unmodified, with its licences, so it is served as separate,
// replaceable files (LGPL-2.1), dwgdxf, rhino3dm, web-ifc
// and draco3d, which are loaded only for DWG, Rhino, IFC and compressed glTF files, and
// the worker that drives them (scripts/parse-worker.ts).
//
// <dir> carries the library version and a hash of the worker and reader files, so a change to
// any of them is a new URL. That lets the host cache the directory for a year
// (vercel.json) instead of revalidating 7.6 MB on every visit. The page reads <dir>
// from src/lib/vendor.json, which this script rewrites.
//
// Also copies the link-preview still from media/ so it is served at media/preview.png.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const lib = join(site, "node_modules/occt-import-js");
const version = JSON.parse(readFileSync(join(lib, "package.json"), "utf8")).version;
const files = [
  ...["three", "three-mesh-bvh", "fflate", "linkedom", "xmlchars", "dwgdxf"].map((name) => [
    join(site, "node_modules", name, "LICENSE"),
    "license." + name + ".txt",
  ]),
  ...["saxes", "meshoptimizer", "acadrust", "rhino3dm", "web-ifc"].map((name) => [join(site, "licenses", name + ".txt"), "license." + name + ".txt"]),
  // The reader of compressed glTF shapes. The page gets it only for a file that has some.
  [join(site, "node_modules/draco3d/draco_decoder_nodejs.js"), "draco_decoder.js"],
  [join(site, "node_modules/draco3d/draco_decoder.wasm"), "draco_decoder.wasm"],
  [join(site, "licenses/Apache-2.0.txt"), "license.draco3d.txt"],
  ...["occt-import-js.js", "occt-import-js.wasm", "license.occt-import-js.txt", "license.occt.txt"].map((f) => [
    join(lib, "dist", f),
    f,
  ]),
  ...["dwgdxf.js", "dwgdxf_bg.wasm"].map((f) => [join(site, "node_modules/dwgdxf/dist/wasm", f), f]),
  ...["rhino3dm.min.js", "rhino3dm.wasm"].map((f) => [join(site, "node_modules/rhino3dm", f), f]),
  ...["web-ifc-api-iife.js", "web-ifc.wasm"].map((f) => [join(site, "node_modules/web-ifc", f), f]),
];
const worker = (
  await build({
    entryPoints: [join(site, "scripts/parse-worker.ts")],
    bundle: true,
    minify: true,
    platform: "browser",
    target: "es2022",
    format: "iife",
    write: false,
  })
).outputFiles[0].contents;
const hash = createHash("sha256").update(worker);
for (const [src] of files) hash.update(readFileSync(src));
const dir = `occt-import-js-${version}-${hash.digest("hex").slice(0, 10)}`;

const vendor = join(site, "public/vendor");
rmSync(vendor, { recursive: true, force: true });
mkdirSync(join(vendor, dir), { recursive: true });
writeFileSync(join(vendor, dir, "parse-worker.js"), worker);
for (const [src, name] of files) copyFileSync(src, join(vendor, dir, name));

const manifest = join(site, "src/lib/vendor.json");
const next = JSON.stringify({ dir, version }, null, 2) + "\n";
let prev = "";
try {
  prev = readFileSync(manifest, "utf8");
} catch {}
if (prev !== next) writeFileSync(manifest, next);

const media = join(site, "public/media");
mkdirSync(media, { recursive: true });
copyFileSync(join(site, "media/preview.png"), join(media, "preview.png"));
console.log(`vendor: public/vendor/${dir}/`);
