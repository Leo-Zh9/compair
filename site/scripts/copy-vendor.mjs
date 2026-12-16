// Copies occt-import-js into public/vendor unmodified, with its licences, so it is
// served as separate, replaceable files (LGPL-2.1). Also copies the link-preview
// still from media/ so it is served at media/preview.png.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(site, "node_modules/occt-import-js/dist");
const dst = join(site, "public/vendor/occt-import-js");
mkdirSync(dst, { recursive: true });
for (const f of ["occt-import-js.js", "occt-import-js.wasm", "license.occt-import-js.txt", "license.occt.txt"]) {
  copyFileSync(join(src, f), join(dst, f));
}

const media = join(site, "public/media");
mkdirSync(media, { recursive: true });
copyFileSync(join(site, "media/preview.png"), join(media, "preview.png"));
