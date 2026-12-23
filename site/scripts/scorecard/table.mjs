// Puts the results of run.mjs into one table, with a column for each run:
//   node scripts/scorecard/table.mjs [--made FOLDER] WHERE FOLDER [WHERE FOLDER ...]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { table } from "./judge.mjs";

const { values: { made }, positionals } = parseArgs({ allowPositionals: true, options: { made: { type: "string" } } });
const pairs = JSON.parse(readFileSync(made ? join(made, "pairs.json") : new URL("pairs.json", import.meta.url), "utf8"));
const runs = [];
for (let i = 0; i < positionals.length; i += 2) {
  const [where, folder] = positionals.slice(i, i + 2);
  const files = pairs.map(({ id }) => join(folder, id + ".json")).filter((file) => existsSync(file));
  const seen = files.map((file) => JSON.parse(readFileSync(file, "utf8")));
  runs.push({ where, results: new Map(seen.map((one) => [one.id, one])) });
}
if (!runs.length) throw new Error("Name each run and the folder of its results.");
for (const group of new Set(pairs.map((pair) => pair.group))) {
  process.stdout.write(table(pairs.filter((pair) => pair.group === group), runs, group) + "\n");
}
