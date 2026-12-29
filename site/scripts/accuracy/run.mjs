// Runs the real browser comparison engine under Node with independent, generated ground truth.
// Diagnostic by default; --gate fails on any classification or measurement miss.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { compare } from "../../src/formats/compare.ts";
import { cases, limits } from "./cases.mjs";
import { judge, judgeLimit, summarize, passes } from "./measure.mjs";

const { values } = parseArgs({ options: {
  format: { type: "string", multiple: true }, only: { type: "string", multiple: true },
  json: { type: "string" }, gate: { type: "boolean" }, tolerance: { type: "string" },
} });
const override = values.tolerance === undefined ? undefined : Number(values.tolerance);
if (override !== undefined && (!Number.isFinite(override) || override < 0.001 || override > 100))
  throw new Error("Choose a tolerance between 0.001 and 100 mm.");
const selected = (list) => list.filter((c) => (!values.format || values.format.includes(c.format)) && (!values.only || values.only.includes(c.id)));
const all = selected(cases()), limited = selected(limits()), chosen = [...all, ...limited];
if (!chosen.length) throw new Error("No accuracy cases selected.");
if (values.only?.some((id) => !chosen.some((c) => c.id === id))) throw new Error("Unknown case or excluded by format filter.");
if (values.format?.some((format) => !chosen.some((c) => c.format === format))) throw new Error("Unknown format or excluded by case filter.");
const require = createRequire(import.meta.url);
let occt;
const reader = async () => (occt ??= require("occt-import-js")());
const revision = (() => {
  try { return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", cwd: new URL(".", import.meta.url) }).trim(); }
  catch { return null; }
})();
const rows = [];
for (const { base, head, ...test } of all) {
  if (override !== undefined) test.settings = { ...test.settings, tolerance: override };
  const start = performance.now();
  let result, report;
  try { ({ report } = await compare(base, head, reader, test.settings)); result = judge(test, report); }
  catch (error) { result = { outcome: "error", error: String(error?.message ?? error), measurement: null }; }
  const row = { ...test, ...result, threshold_mm: report?.threshold_mm, precision: report?.error_bounds?.precisionTier,
    elapsedMs: Math.round(performance.now() - start) };
  rows.push(row);
  const m = row.measurement;
  const measured = m?.actual === undefined ? "" : " (" + m.actual.toPrecision(5) + " " + m.unit +
    ", expected " + m.expected.toPrecision(5) + ", " + m.status + ")";
  console.log(row.id + ": " + row.outcome + measured + (row.error ? " — " + row.error : ""));
}
// Refusals and limits are scored apart, so that they are never counted as detections or as correct absence.
const limitRows = [];
for (const { base, head, ...test } of limited) {
  if (override !== undefined) test.settings = { ...test.settings, tolerance: override };
  let report, error;
  try { ({ report } = await compare(base, head, reader, test.settings)); }
  catch (thrown) { error = String(thrown?.message ?? thrown); }
  const outcome = judgeLimit(test.expected, report, error);
  limitRows.push({ id: test.id, format: test.format, expected: test.expected.result, outcome, error,
    coverage: report?.coverage?.state, changes: report?.changes.map(({ category, evidence }) => ({ category, evidence })),
    remarks: report?.remarks });
  console.log(test.id + ": " + outcome + (outcome === test.expected.result ? "" : " (expected " + test.expected.result + ")"));
}
const handled = limitRows.filter((r) => r.outcome === r.expected).length;
const formats = [...new Set(rows.map((r) => r.format))];
const perFormat = Object.fromEntries(formats.map((f) => [f, summarize(rows.filter((r) => r.format === f))]));
const summary = summarize(rows), accepted = rows.filter(passes).length;
console.table(formats.map((format) => ({ format, total: perFormat[format].total, ...perFormat[format].counts,
  numeric_ok: perFormat[format].measurements.within_error, identity_ok: perFormat[format].identity.match,
  direction_ok: perFormat[format].direction.match, partial: perFormat[format].coverage.partial,
  incomplete: perFormat[format].coverage.inconclusive })));
console.log("Accepted " + accepted + "/" + rows.length + " cases; " + JSON.stringify(summary));
console.log("Handled " + handled + "/" + limitRows.length + " pairs that cannot be answered in full; " + JSON.stringify(
  Object.fromEntries(["refused", "disclosed", "uncertified", "reassured", "failed", "error"].map((o) => [o, limitRows.filter((r) => r.outcome === o).length]))));
const distinct = (key) => [...new Set(rows.map((r) => r[key]).filter((v) => v !== undefined))];
const version = (name) => JSON.parse(readFileSync(new URL("../../node_modules/" + name + "/package.json", import.meta.url))).version;
// The CAD reader is only loaded for STEP, IGES and BREP cases.
const libraries = Object.fromEntries(["three", "three-mesh-bvh", ...(occt ? ["occt-import-js"] : [])].map((name) => [name, version(name)]));
if (values.json) writeFileSync(values.json, JSON.stringify({ schema: 3, revision, node: process.version,
  threshold_mm: distinct("threshold_mm"), precision: distinct("precision"), libraries,
  summary, perFormat, accepted, rows, limits: limitRows }, null, 2) + "\n");
if (values.gate && (accepted !== rows.length || handled !== limitRows.length)) process.exitCode = 1;
