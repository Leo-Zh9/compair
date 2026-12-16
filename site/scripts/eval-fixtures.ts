// Runs the in-browser approximate diff under Node on the controlled fixtures and
// prints what it finds next to the ground truth in truth.json.
// Usage: node scripts/eval-fixtures.ts [fixture-dir ...]   (Node 24, from site/)

import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { approximateDiff } from "../src/approx/diff.ts";
import { flatten, OCCT_PARAMS } from "../src/approx/flatten.ts";
import type { OcctMesh, OcctNode } from "../src/approx/flatten.ts";

const require = createRequire(import.meta.url);
const occt = await require("occt-import-js")();

function parse(file: string) {
  const r = occt.ReadStepFile(new Uint8Array(readFileSync(file)), OCCT_PARAMS);
  if (!r.success) throw new Error(`cannot read ${file}`);
  const meshes: OcctMesh[] = r.meshes.map((m: any) => ({
    name: m.name ?? "",
    positions: Float32Array.from(m.attributes.position.array),
    index: Uint32Array.from(m.index.array),
  }));
  return flatten(r.root as OcctNode, meshes);
}

const root = new URL("../../fixtures/controlled/", import.meta.url).pathname;
const dirs = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(root).filter((d) => !d.endsWith(".json")).map((d) => join(root, d));

for (const dir of dirs) {
  const truth = JSON.parse(readFileSync(join(dir, "truth.json"), "utf8"));
  const t0 = Date.now();
  const { report } = approximateDiff(parse(join(dir, "base.step")), parse(join(dir, "head.step")));
  const ms = Date.now() - t0;
  const found = new Map<string, number>();
  for (const c of report.changes) {
    const k = `${c.category} ${c.name}`;
    found.set(k, (found.get(k) ?? 0) + 1);
  }
  console.log(`\n## ${dir.split("/").pop()} (${ms} ms): ${truth.description}`);
  console.log("truth: " + truth.expected.map((e: any) => `${e.category} ${e.target}`).join("; "));
  console.log("approx: " + ([...found].map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join("; ") || "no changes"));
  if (report.registration) console.log("registration: " + report.registration.translation_mm.map((v) => v.toFixed(2)).join(", "));
}
