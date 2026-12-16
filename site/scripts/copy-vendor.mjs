// Copies the STEP reader into public/vendor/<dir>/ before every dev run and build:
// occt-import-js unmodified, with its licences, so it is served as separate,
// replaceable files (LGPL-2.1), and the worker that drives it (scripts/parse-worker.js).
//
// <dir> carries the library version and a hash of all four files, so a change to
// any of them is a new URL. That lets the host cache the directory for a year
// (vercel.json) instead of revalidating 7.6 MB on every visit. The page reads <dir>
// from src/lib/vendor.json, which this script rewrites.
//
// Also copies the link-preview still from media/ so it is served at media/preview.png.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const lib = join(site, "node_modules/occt-import-js");
const version = JSON.parse(readFileSync(join(lib, "package.json"), "utf8")).version;
const files = [
  [join(site, "scripts/parse-worker.js"), "parse-worker.js"],
  ...["occt-import-js.js", "occt-import-js.wasm", "license.occt-import-js.txt", "license.occt.txt"].map((f) => [join(lib, "dist", f), f]),
];
const hash = createHash("sha256");
for (const [src] of files) hash.update(readFileSync(src));
const dir = `occt-import-js-${version}-${hash.digest("hex").slice(0, 10)}`;

const vendor = join(site, "public/vendor");
rmSync(vendor, { recursive: true, force: true });
mkdirSync(join(vendor, dir), { recursive: true });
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
copyFileSync(join(site, "media/review.mp4"), join(media, "review.mp4"));
console.log(`vendor: public/vendor/${dir}/`);
