// Run from the target worktree. Import the reader only from the installed Action.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { contents } from "../src/formats/contents.ts";
import { count } from "../src/formats/remarks.ts";
import { Unsupported } from "../src/formats/unsupported.ts";
import { measurementPair, propertyDisplay } from "../src/lib/format.ts";
import { onlyRemarks } from "../src/lib/remarks.ts";
import { LABEL } from "../src/types.ts";

const args = process.argv.slice(2);
const git = args[0] === "--git";
const out = (message) => process.stdout.write(message + "\n");
const quote = (value) =>
  String.fromCharCode(96) +
  String(value ?? "—")
    .replace(/[\x00-\x1f\x60\x7f]/g, " ")
    .slice(0, 300)
    .replaceAll("|", "\\|") +
  String.fromCharCode(96);
function read(name, rev) {
  let buf = rev
    ? execFileSync("git", ["cat-file", "blob", rev + ":" + name], { maxBuffer: 100 * 1024 * 1024 })
    : readFileSync(name);
  if (rev && buf.subarray(0, 100).toString().startsWith("version https://git-lfs.github.com/spec/v1")) {
    buf = execFileSync("git", ["lfs", "smudge"], { input: buf, maxBuffer: 100 * 1024 * 1024 });
  }
  return { name, bytes: new Uint8Array(buf) };
}
// Libraries may log input strings. Keep diagnostics out of Markdown and workflow commands.
console.log = console.info = console.warn = console.error = () => {};
const unit = process.env.DATUM_UNIT || "mm";
const headUnit = process.env.DATUM_HEAD_UNIT || unit;
let cad;
const reader = () => (cad ??= occt());
async function describe([path, rev, json]) {
  if (!path || (rev && !json)) throw new Error("Expected a path, or a path, a revision and a file for the JSON.");
  const found = JSON.stringify(await contents(read(path, rev), reader, headUnit));
  if (json) writeFileSync(json, found);
  else out(found);
}
async function review() {
  const [old, next, base, head, json] = git ? args.slice(1) : args;
  if (!old || !next || (git && (!base || !head || !json))) throw new Error("Expected two revision paths.");
  const settings = {
    base: process.env.DATUM_BASE_UNIT || unit,
    head: headUnit,
    tolerance: Number(process.env.DATUM_THRESHOLD || 0.15),
  };
  const run = (a, b) => compare(a, b, reader, settings);
  const files = [read(old, base), read(next, head)];
  const { report } = await run(...files).catch(async (error) => {
    // The old file is read first. A damaged new file must fail even when the old one is unsupported.
    if (error instanceof Unsupported) await run(files[1], files[1]);
    throw error;
  });
  if (json) writeFileSync(json, JSON.stringify(report));
  out("### " + quote(next) + "\n");
  for (const note of report.notes) out("> " + note);
  for (const { name, base, head } of report.undrawn ?? []) out("> Not drawn: " + count(Math.max(base, head), "face") + " of " + quote(name));
  out("");
  if (!report.changes.length && !onlyRemarks(report))
    out(/\.(stl|3mf|obj)$/i.test(next) && !report.same_triangles ? "No change found, but the file is not identical." : "No changes detected within the supported checks.");
  if (report.changes.length) out("| Part | Change | Before | After |\n| --- | --- | ---: | ---: |");
  for (const c of report.changes.slice(0, 30)) {
    let label = LABEL[c.category], before = "—", after = "—";
    if (c.field || c.category === "quantity_changed") {
      const display = propertyDisplay(c.field ?? "quantity", c.before, c.after);
      label = quote(display.field);
      before = quote(display.before);
      after = quote(display.after);
    } else if (c.evidence?.mirrored) {
      label = "Replaced by its mirror image, or a feature moved to the mirrored place";
    } else if (c.evidence?.max_sample_mm != null) {
      label = "Peak sampled difference · " + Number(c.evidence.max_sample_mm.toPrecision(4)) + " mm";
      // A computed area always differs in its last digits.
      const [old, now] = [c.before, c.after].map((side) => Number(side?.area_mm2?.toFixed(3)));
      if (Math.abs(now - old) > 0) {
        label = "Surface area (mm²)<br>" + label;
        ({ before, after } = measurementPair([old], [now]));
      }
    } else if (c.evidence?.centroid_moved_mm != null) {
      label = "Moved " + Number(c.evidence.centroid_moved_mm.toPrecision(4)) + " mm" + (c.evidence.turned ? " · rotated" : "");
    }
    out("| " + quote(c.name) + " | " + label + " | " + before + " | " + after + " |");
  }
  if (report.changes.length > 30) out("\nSee the JSON report for all " + report.changes.length + " changes.");
  // A change of a block stands for those of its entities. A hole that went from it is a removal too.
  const found = new Set(report.changes.flatMap((c) => [c.category, ...(c.evidence?.entities ?? []).map((e) => e.category)]));
  if ((process.env.FAIL_ON ?? "").split(",").some((c) => found.has(c.trim()))) process.exitCode = 1;
}
const describing = args[0] === "--describe";
try {
  await (describing ? describe(args.slice(1)) : review());
} catch (error) {
  if (error instanceof Unsupported) {
    out(error.message);
    process.exitCode = 65; // Node.js itself uses the low numbers
  } else {
    process.stderr.write(
      `Datum could not ${describing ? "read the file" : "compare files"}. ` +
        String(error.message)
          .replace(/[\r\n:]/g, " ")
          .slice(0, 400) +
        "\n",
    );
    process.exitCode = 2;
  }
}
