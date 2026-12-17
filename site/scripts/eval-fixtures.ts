// Runs the in-browser approximate diff under Node on the controlled fixtures and
// prints what it finds next to the ground truth in truth.json.
// Usage: node scripts/eval-fixtures.ts [fixture-dir ...]   (Node 24, from site/)

import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { compare } from "../src/formats/compare.ts";

const require = createRequire(import.meta.url);
const occt = await require("occt-import-js")();
const file = (name: string) => ({ name, bytes: new Uint8Array(readFileSync(name)) });

const root = new URL("../../fixtures/controlled/", import.meta.url).pathname;
const dirs = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(root)
      .filter((d) => !d.endsWith(".json"))
      .map((d) => join(root, d));

for (const dir of dirs) {
  const truth = JSON.parse(readFileSync(join(dir, "truth.json"), "utf8"));
  const t0 = Date.now();
  const { report } = await compare(file(join(dir, "base.step")), file(join(dir, "head.step")), async () => occt);
  const ms = Date.now() - t0;
  const found = new Map<string, number>();
  for (const c of report.changes) {
    const k = `${c.category} ${c.name}`;
    found.set(k, (found.get(k) ?? 0) + 1);
  }
  console.log(`\n## ${dir.split("/").pop()} (${ms} ms): ${truth.description}`);
  console.log("truth: " + truth.expected.map((e: any) => `${e.category} ${e.target}`).join("; "));
  console.log("approx: " + ([...found].map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join("; ") || "no changes"));
  if (report.registration)
    console.log("registration: " + report.registration.translation_mm.map((v) => v.toFixed(2)).join(", "));
}
