// Scores Compair against revision pairs with known answers.
//   node scripts/quality.mjs [SITE]                 score one checkout's browser engine
//   node scripts/quality.mjs SITE --floor BASE_SITE fail if anything BASE_SITE gets right is now wrong
//   --comment    also score the exact engine and the pull request comment (needs the built CLI)
//   --fresh DIR  include random pairs from scripts/fresh_pairs.py
// CI runs the copy on main against the pull request, so a change cannot edit its own exam.
import { execFile } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.DO_NOT_TRACK = "1"; // the exam is no use of the tools
const self = fileURLToPath(import.meta.url);
const run = (cmd, argv, { input, ...options } = {}) =>
  new Promise((ok, fail) => {
    const child = execFile(cmd, argv, { maxBuffer: 1 << 26, timeout: 180000, ...options }, (error, out) =>
      error ? fail(error) : ok(out));
    child.stdin.end(input);
  });

const surfaces = {
  // The browser engine, as the website and non-STEP reviews use it.
  async browser(site, paths) {
    const { compare } = await import(pathToFileURL(join(site, "src/formats/compare.ts")).href);
    const occt = await createRequire(join(site, "package.json"))("occt-import-js")();
    const files = paths.map((name) => ({ name, bytes: new Uint8Array(readFileSync(name)) }));
    const { report } = await compare(...files, async () => occt);
    const text = await run(process.execPath, ["--no-warnings", join(site, "scripts/review.mjs"), ...paths], { cwd: site });
    return { changes: report.changes, text };
  },
  // The exact engine and the comment it produces, as STEP pull requests get them.
  async comment(site, paths) {
    const root = join(site, "..");
    const env = { ...process.env, COMPAIR_GEOM: join(root, "workers/geometry/.venv/bin/compair-geom") };
    const json = await run(join(root, "services/api/bin/compair"), ["diff", "-format", "json", ...paths], { env });
    const render = `import json, sys; from render_comment import render
file = dict(fileStatus="M", basePath="part.step", headPath="part.step", state="analyzed", report=json.load(sys.stdin))
print(render(dict(baseCommit="a" * 40, headCommit="b" * 40, files=[file]), "standard", "report"))`;
    const text = await run("python3", ["-c", render], { cwd: join(root, ".github/actions/revision-report"), input: json });
    return { changes: JSON.parse(json).changes ?? [], text };
  },
};

const args = process.argv.slice(2);
// Each answer comes from its own process. An engine that exits early or prints a score of its
// own only fails its own question.
if (args[0] === "--answer") {
  const [, site, surface, ...paths] = args;
  const answer = JSON.stringify(await surfaces[surface](site, paths));
  await new Promise(() => process.stdout.write("\n" + answer, () => process.exit(0)));
}

async function ask(site, surface, pair) {
  // A neutral folder: the path says nothing about which question this is.
  const dir = mkdtempSync(join(tmpdir(), "pair-"));
  try {
    const paths = ["base.step", "head.step"].map((name) => join(dir, name));
    paths.forEach((path, i) => copyFileSync(join(pair, i ? "head.step" : "base.step"), path));
    const out = await run(process.execPath, ["--no-warnings", self, "--answer", site, surface, ...paths]);
    const { changes, text } = JSON.parse(out.split("\n").at(-1));
    if (Array.isArray(changes) && typeof text === "string") return { changes, text: text.replaceAll(dir, "") };
  } catch (error) {
    console.error(`${surface} ${pair}: ${String(error.stderr || error.message).slice(-400)}`);
  } finally {
    rmSync(dir, { recursive: true });
  }
  return null;
}

const option = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? null : resolve(args.splice(i, 2)[1]);
};
const flag = (name) => args.includes(name) && Boolean(args.splice(args.indexOf(name), 1));
const floorSite = option("--floor"), fresh = option("--fresh");
const chosen = flag("--comment") ? ["browser", "comment"] : ["browser"];
const site = resolve(args[0] ?? join(dirname(self), ".."));

const read = (dir, file) =>
  Object.entries(JSON.parse(readFileSync(file, "utf8"))).map(([name, { most, says = {} }]) => ({
    name, most, dir: join(dir, name), says: Object.entries(says).map(([fact, p]) => [fact, new RegExp(p, "i")]),
    expected: JSON.parse(readFileSync(join(dir, name, "truth.json"), "utf8")).expected.map((e) => e.category),
  }));
const known = read(join(dirname(self), "../../fixtures/controlled"), join(dirname(self), "quality-facts.json"));
const exam = [...known, ...(fresh ? read(fresh, join(fresh, "facts.json")) : [])];
const kinds = (list) => [...new Set(list)].sort().join();

async function score(site) {
  const jobs = chosen.flatMap((surface) => exam.map((pair) => ({ surface, pair })));
  const queue = [...jobs];
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
    for (let job; (job = queue.shift()); ) job.answer = await ask(site, job.surface, job.pair.dir);
  }));
  const passed = new Map();
  for (const { surface, pair, answer } of jobs) {
    const check = (what, test) => passed.set(`${surface} ${pair.name}: ${what}`, answer !== null && test());
    check(`kinds of change are ${kinds(pair.expected) || "none"}`, () => kinds(answer.changes.map((c) => c.category)) === kinds(pair.expected));
    check("reports no extra changes", () => answer.changes.length <= Math.max(pair.most, pair.expected.length));
    for (const [fact, pattern] of pair.says) check(fact, () => pattern.test(answer.text));
    // Listing every possible phrase would pass the line above, so no other pair's answer may appear.
    if (pair.says.length || !pair.expected.length) check("claims nothing that belongs to another pair", () =>
      !known.some((other) => other !== pair && !(fresh && pair.dir.startsWith(fresh) && pair.expected.length)
        && other.says.some(([fact, pattern]) => pattern.test(answer.text) && !pair.says.some(([mine]) => mine === fact))));
  }
  return passed;
}

const floor = floorSite && (await score(floorSite));
const result = await score(site);
let lost = 0;
for (const [name, ok] of result) {
  const regressed = floor?.get(name) && !ok;
  if (regressed) lost++;
  console.log(`${ok ? "pass" : regressed ? "LOST" : "todo"}  ${name}`);
}
const count = (m) => [...m.values()].filter(Boolean).length;
console.log(`\nQuality ${count(result)}/${result.size}` + (floor ? ` (floor ${count(floor)})` : ""));
if (lost) console.log(`ERROR ${lost} answer(s) that main gets right are now wrong.`);
process.exitCode = lost ? 1 : 0;
