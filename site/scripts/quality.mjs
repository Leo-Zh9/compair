// Scores a comparison engine against fixtures with known answers.
//   node scripts/quality.mjs [SITE]                 score one checkout's engine
//   node scripts/quality.mjs SITE --floor BASE_SITE fail if anything BASE_SITE gets right is now wrong
//   add --fresh DIR to include random pairs from scripts/fresh_pairs.py
//   add --comment to also score the exact engine and the pull request comment (needs the built CLI)
// CI runs the copy on main against the pull request, so a change cannot edit its own exam.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? null : resolve(args.splice(i, 2)[1]);
};
const floorSite = option("--floor");
const fresh = option("--fresh");
const read = (dir, file) => Object.entries(JSON.parse(readFileSync(file, "utf8"))).map(([pair, wording]) => [dir, pair, wording]);
const exam = read(join(here, "../../fixtures/controlled"), join(here, "quality-facts.json"));
if (fresh) exam.push(...read(fresh, join(fresh, "facts.json")));

const run = (cmd, argv, options) => execFileSync(cmd, argv, { encoding: "utf8", maxBuffer: 1 << 26, ...options });

// The browser engine, as the website and non-STEP reviews use it.
async function browser(site) {
  const { compare } = await import(pathToFileURL(join(site, "src/formats/compare.ts")).href);
  const occt = await createRequire(join(site, "package.json"))("occt-import-js")();
  return async (paths) => {
    const files = paths.map((name) => ({ name, bytes: new Uint8Array(readFileSync(name)) }));
    const { report } = await compare(...files, async () => occt);
    const text = run(process.execPath, ["--no-warnings", join(site, "scripts/review.mjs"), ...paths], { cwd: site });
    return { changes: report.changes, text: text.split("\n").slice(1).join("\n") }; // the first line repeats the path
  };
}

// The exact engine and the pull request comment it produces.
async function comment(site) {
  const root = join(site, "..");
  const env = { ...process.env, DATUM_GEOM: join(root, "workers/geometry/.venv/bin/datum-geom") };
  const render = `import json, sys; from render_comment import render
report = json.load(sys.stdin)
file = dict(fileStatus="M", basePath="part.step", headPath="part.step", state="analyzed", report=report)
print(render(dict(baseCommit="a" * 40, headCommit="b" * 40, files=[file]), "standard", "report"))`;
  return async (paths) => {
    const json = run(join(root, "services/api/bin/datum"), ["diff", "-format", "json", ...paths], { env });
    const cwd = join(root, ".github/actions/revision-report");
    return { changes: JSON.parse(json).changes ?? [], text: run("python3", ["-c", render], { cwd, input: json }) };
  };
}

const surfaces = { browser, comment };
const chosen = (args.includes("--comment") ? args.splice(args.indexOf("--comment"), 1) && ["browser", "comment"] : ["browser"]);

async function score(site) {
  const passed = new Map();
  for (const surface of chosen) {
    const review = await surfaces[surface](site);
    for (const [fixtures, pair, wording] of exam) {
      const { expected } = JSON.parse(readFileSync(join(fixtures, pair, "truth.json"), "utf8"));
      const { changes, text } = await review(["base.step", "head.step"].map((f) => join(fixtures, pair, f)));
      const kinds = (list) => [...new Set(list.map((c) => c.category))].sort().join();
      passed.set(`${surface} ${pair}: kinds of change are ${kinds(expected) || "none"}`, kinds(changes) === kinds(expected));
      for (const [fact, pattern] of Object.entries(wording))
        passed.set(`${surface} ${pair}: ${fact}`, new RegExp(pattern, "i").test(text));
    }
  }
  return passed;
}

const floor = floorSite && (await score(floorSite));
const result = await score(resolve(args[0] ?? join(here, "..")));
let lost = 0;
for (const [name, ok] of result) {
  const regressed = floor?.get(name) && !ok;
  if (regressed) lost++;
  console.log(`${ok ? "pass" : regressed ? "LOST" : "todo"}  ${name}`);
}
const count = (m) => [...m.values()].filter(Boolean).length;
console.log(`\nQuality ${count(result)}/${result.size}` + (floor ? ` (floor ${count(floor)})` : ""));
if (lost) { console.log(`ERROR ${lost} answer(s) that main gets right are now wrong.`); process.exit(1); }
