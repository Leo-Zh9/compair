// Builds the samples of file-samples.json with the comparison that visitors run on their own files.
// The files come from pinned public commits and are kept in .data/datasets. Usage: node build-file-samples.ts [name ...]
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { freshWhenFull } from "../src/formats/model.ts";
import { defaults, ext, type Settings } from "../src/formats/settings.ts";
import { pack, parse } from "../src/lib/packed.ts";
import type { SampleInfo } from "../src/types.ts";

type Listed = Omit<SampleInfo, "counts" | "bytes">;

const at = (path: string) => new URL(path, import.meta.url);
const listed: Listed[] = JSON.parse(readFileSync(at("file-samples.json"), "utf8"));
const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !listed.some((s) => s.name === name));
if (unknown.length) throw new Error("Not in file-samples.json: " + unknown.join(", "));

const settings: Settings = { ...defaults, precision: "high" };
const raw = (s: Listed, side: "base" | "head") =>
  `https://raw.githubusercontent.com/${s.repo}/${s[side].commit}/${s[side].path.split("/").map(encodeURIComponent).join("/")}`;

async function file(s: Listed, side: "base" | "head") {
  const type = ext(s[side].path), dir = at(`../../.data/datasets/${s.name}/`), kept = new URL(`${side}.${type}`, dir);
  if (!existsSync(kept)) {
    const answer = await fetch(raw(s, side));
    if (!answer.ok) throw new Error(`${answer.status} for ${raw(s, side)}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(kept, new Uint8Array(await answer.arrayBuffer()));
  }
  return { name: s[side].path.split("/").at(-1)!, bytes: new Uint8Array(readFileSync(kept)) };
}

const indexFile = at("../src/sample-index.json");
let index: SampleInfo[] = JSON.parse(readFileSync(indexFile, "utf8"));
for (const s of listed.filter((s) => !wanted.length || wanted.includes(s.name))) {
  const [old, now] = [await file(s, "base"), await file(s, "head")];
  const { report, scene } = await compare(old, now, freshWhenFull(occt), settings);
  outlined(scene);
  const { head, bin } = parse(pack({
    made: { by: "site", app: "", at: "" }, title: s.title, files: { old: old.name, new: now.name },
    formats: [ext(old.name), ext(now.name)], settings, notes: [], report, scene,
  }, 0));
  const out = at(`../public/samples/${s.name}/`), write = (name: string, data: string | Uint8Array) => writeFileSync(new URL(name, out), data);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  write("scene.json", JSON.stringify(head.scene));
  write("report.json", JSON.stringify(head.report));
  write("geometry.bin", new Uint8Array(bin));
  copyFileSync(at(`../licenses/${s.license}.txt`), new URL("LICENSE.txt", out));
  write("SOURCE.txt", `${s.project}\nLicense: ${s.license} (see LICENSE.txt)\n\n`
    + "Changed from the public source files below: converted to meshes or lines, compared and packed for this viewer. The result keeps the design licence.\n"
    + `\nbase: ${raw(s, "base")}\nhead: ${raw(s, "head")}\n`);
  const bytes = ["scene.json", "report.json", "geometry.bin"].reduce((sum, name) => sum + readFileSync(new URL(name, out)).length, 0);
  index = [...index.filter(({ name }) => name !== s.name), { ...s, counts: report.counts ?? {}, bytes }];
  console.log(s.name, bytes, JSON.stringify(report.counts), report.notes ?? "");
}
writeFileSync(indexFile, JSON.stringify(index, null, 1) + "\n");
