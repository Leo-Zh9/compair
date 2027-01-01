// Builds the samples of file-samples.json with the comparison that visitors run on their own files.
// The STEP files are kept in .data/datasets/<name>/. Usage: node scripts/build-file-samples.ts [name ...]
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import occt from "occt-import-js";
import { resolveOcctParams, type TessellationParams } from "../src/approx/flatten.ts";
import type { Parsed } from "../src/approx/diff.ts";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { finalizeCadRead, freshWhenFull, model, readStepDef } from "../src/formats/model.ts";
import { defaults } from "../src/formats/settings.ts";
import { runTwoPhaseSplitCompare } from "../src/formats/step/stepPool.ts";
import { planStepSplit, stitchSplitResults, type DefMeshResult } from "../src/formats/step/stepSplit.ts";
import { CUT, FULL, pack, packCuts, parse } from "../src/lib/packed.ts";
import type { SampleInfo } from "../src/types.ts";

type Side = "base" | "head";
type File = { name: string; bytes: Uint8Array };
type Listed = Omit<SampleInfo, "counts" | "bytes"> & {
  host?: string;
  only?: string[]; // the assemblies to keep
  without_over_mm?: number[]; // leaves out parts larger than this, smallest side first
};

const at = (path: string) => new URL(path, import.meta.url);
const listed: Listed[] = JSON.parse(readFileSync(at("file-samples.json"), "utf8"));
const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !listed.some((s) => s.name === name));
if (unknown.length) throw new Error("Not in file-samples.json: " + unknown.join(", "));

const reader = freshWhenFull(occt), tier = "standard", settings = { ...defaults };

function source(s: Listed, side: Side, kind = "blob") {
  const path = s[side].path.replace(/(\.7z)\/.*/, "$1").split("/").map(encodeURIComponent).join("/");
  return `${s.host ?? "https://github.com/"}${s.repo}/${s.host ? "-/" : ""}${kind}/${s[side].commit}/${path}`;
}

async function file(s: Listed, side: Side): Promise<File> {
  const kept = at(`../../.data/datasets/${s.name}/${side}.step`);
  if (!existsSync(kept)) {
    if (/\.7z\//.test(s[side].path)) throw new Error(`Unpack ${source(s, side, "raw")} and save its STEP file as ${kept.pathname}`);
    const answer = await fetch(source(s, side, "raw"));
    if (!answer.ok) throw new Error(`${answer.status} for ${answer.url}`);
    mkdirSync(new URL(".", kept), { recursive: true });
    writeFileSync(kept, new Uint8Array(await answer.arrayBuffer()));
  }
  return { name: side + ".step", bytes: new Uint8Array(readFileSync(kept)) };
}

function trim(s: Listed, parsed: Parsed) {
  const over = ({ positions }: Parsed["parts"][number]) => {
    const size = [0, 1, 2].map((axis) => {
      let low = Infinity, high = -Infinity;
      for (let i = axis; i < positions.length; i += 3) {
        low = Math.min(low, positions[i]);
        high = Math.max(high, positions[i]);
      }
      return high - low;
    }).sort((a, b) => a - b);
    return s.without_over_mm!.every((most, i) => size[i] > most);
  };
  if (s.only) parsed.parts = parsed.parts.filter((p) => p.path.some((name) => s.only!.includes(name)));
  if (s.without_over_mm) parsed.parts = parsed.parts.filter((p) => !over(p));
  return parsed;
}

// Large assemblies are read part by part, and the changed parts once more in finer steps, as in the browser.
async function result(s: Listed) {
  const files = { base: await file(s, "base"), head: await file(s, "head") }, params = resolveOcctParams(tier);
  const plans = { base: planStepSplit(files.base.bytes), head: planStepSplit(files.head.bytes) };
  const of = (base: Parsed, head: Parsed, mixedDeflection = false) =>
    compare(files.base, files.head, reader, settings, undefined, undefined, { preParsed: { base: trim(s, base), head: trim(s, head) }, precisionTier: tier, mixedDeflection });
  const { base: basePlan, head: headPlan } = plans;
  if (!basePlan.splittable || !headPlan.splittable)
    return of(await model(files.base, 1, reader, params), await model(files.head, 1, reader, params));

  const read = async (side: Side, ids?: string[], to: TessellationParams = params) => {
    const out = new Map<string, DefMeshResult>();
    for (const { defId, stepBytes } of (side === "base" ? basePlan : headPlan).definitions) {
      if (ids && !ids.includes(defId)) continue;
      const { meshes } = await readStepDef(stepBytes, reader, to, defId + ".step");
      out.set(defId, { defId, meshes: meshes.map(({ name, attributes: { position, normal }, index, color, brep_faces, partOf }) => ({
        name: name || "",
        positions: Float64Array.from(position.array),
        ...(normal && { normals: Float64Array.from(normal.array) }),
        index: Uint32Array.from(index.array),
        ...(color && { color: [...color] as [number, number, number] }),
        ...(brep_faces && { brep_faces }),
        ...(partOf !== undefined && { partOf }),
      })) });
    }
    return out;
  };
  const joined = (side: Side, meshes: Map<string, DefMeshResult>) => {
    const { root, meshes: all } = stitchSplitResults(side === "base" ? basePlan : headPlan, meshes);
    return finalizeCadRead(root, all, files[side].bytes, "step", 1, params);
  };
  return runTwoPhaseSplitCompare({
    basePlan, headPlan, pass1Tier: tier,
    runPass1: async () => {
      const baseResults = await read("base"), headResults = await read("head");
      return { baseResults, headResults, out: await of(joined("base", baseResults), joined("head", headResults)) };
    },
    tessellateSubset: read,
    compareRefined: (base, head, { mixedDeflection }) => of(joined("base", base), joined("head", head), mixedDeflection),
  });
}

const indexFile = at("../src/sample-index.json");
let index: SampleInfo[] = JSON.parse(readFileSync(indexFile, "utf8"));
const month = new Date().toLocaleDateString("en", { month: "long", year: "numeric" });
for (const s of listed.filter(({ name }) => !wanted.length || wanted.includes(name))) {
  const { report, scene } = await result(s);
  outlined(scene);
  // Two bytes for each number of a mark are fine enough to draw it.
  for (const mesh of scene.meshes) if (mesh.changedCuts)
    mesh.changedCuts = Float32Array.from(packCuts(mesh.changedCuts), (n, k) => (k % CUT < 2 ? n : n / FULL));
  const { head, bin } = parse(pack({
    made: { by: "site", app: "", at: "" }, title: s.title, files: { old: "base.step", new: "head.step" },
    formats: ["step", "step"], settings, notes: [], report, scene,
  }, 0));
  const out = at(`../public/samples/${s.name}/`), data = {
    "scene.json": JSON.stringify(head.scene), "report.json": JSON.stringify(head.report), "geometry.bin": new Uint8Array(bin),
  };
  mkdirSync(out, { recursive: true });
  for (const [name, content] of Object.entries(data)) writeFileSync(new URL(name, out), content);
  const own = at(`../licenses/${s.name}.txt`); // names the owner of the design
  copyFileSync(existsSync(own) ? own : at(`../licenses/${s.license}.txt`), new URL("LICENSE.txt", out));
  writeFileSync(new URL("SOURCE.txt", out), `${s.project}\nLicense: ${s.license} (see LICENSE.txt)\n\n`
    + `Changed in ${month} from the public source files below: converted to meshes, compared and packed for this viewer. ${s.only ? "Only part of the assembly is kept. " : ""}The result keeps the design licence.\n`
    + `\nbase: ${source(s, "base")}\nhead: ${source(s, "head")}\n`);
  const { only, without_over_mm, ...text } = s;
  const bytes = Object.values(data).reduce((sum, { length }) => sum + length, 0), entry = { ...text, counts: report.counts ?? {}, bytes };
  index = index.some(({ name }) => name === s.name) ? index.map((old) => (old.name === s.name ? entry : old)) : [...index, entry];
  console.log(s.name, bytes, JSON.stringify(report.counts));
}
writeFileSync(indexFile, JSON.stringify(index, null, 1) + "\n");
