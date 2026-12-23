// Puts the results of run.mjs into one table, with a column for each run:
//   node scripts/scorecard/table.mjs WHERE FOLDER [WHERE FOLDER ...]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { table } from "./judge.mjs";

const pairs = JSON.parse(readFileSync(new URL("pairs.json", import.meta.url), "utf8"));
const runs = [];
for (let i = 2; i < process.argv.length; i += 2) {
  const [where, folder] = process.argv.slice(i, i + 2);
  const files = pairs.map(({ id }) => join(folder, id + ".json")).filter((file) => existsSync(file));
  const seen = files.map((file) => JSON.parse(readFileSync(file, "utf8")));
  runs.push({ where, results: new Map(seen.map((one) => [one.id, one])) });
}
if (!runs.length) throw new Error("Name each run and the folder of its results.");
process.stdout.write(table(pairs, runs));
