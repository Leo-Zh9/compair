import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../src/formats/compare.ts";
import { cases, limits } from "./accuracy/cases.mjs";
import { judge, judgeLimit, passes, summarize } from "./accuracy/measure.mjs";

const report = (changes = [], remarks = []) => ({ changes, remarks, coverage: { method: "mesh", state: "limited" } });
const measurement = { kind: "surface", value: 0.02, unit: "mm", errorLimit: 0.001 };
const positive = { expected: { category: "geometry_modified", measurement } };
const negative = { expected: { category: null, measurement: null } };
const one = (evidence = { max_sample_mm: 0.02 }) => ({ category: "geometry_modified", evidence });
const row = (fixture, actual) => ({ ...fixture, ...judge(fixture, actual) });

test("accuracy cases use distinct IDs and independent, source-precision-aware truth", () => {
  const all = cases(), ids = new Map(all.map((c) => [c.id, c]));
  assert.equal(ids.size, all.length);
  assert.equal(ids.get("OBJ/opening-0.1").expected.measurement.value, 0.05);
  assert.equal(ids.get("OBJ/grow-0.02-at-1000000").expected.measurement.value, 0.02);
  assert.notDeepEqual(ids.get("OBJ/grow-0.02-at-1000000").base.bytes, ids.get("OBJ/grow-0.02-at-1000000").head.bytes);
  const binary = ids.get("STL-binary/source-quantization-control");
  assert.equal(binary.expected.category, null);
  assert.deepEqual(binary.base.bytes, binary.head.bytes);
  assert.ok(ids.get("glTF/grow-0.02-at-node-offset").expected.measurement.value > 0.01999);
  assert.equal(ids.get("DAE/grow-0.02-at-1000000").expected.measurement.value, 0.02);
  assert.equal(ids.get("DAE/nested-shared-instance-move-0.5").expected.measurement.value, 0.5);
  assert.equal(ids.get("DAE/nested-shared-instance-move-0.5").expected.identity, "target");
  assert.deepEqual(ids.get("DAE/nested-shared-instance-move-0.5").expected.direction, { before: [35,5,5], after: [35.5,5,5] });
  assert.equal(ids.get("URDF/Xacro/expanded-limit-0.001").head.name, "robot.xacro");
  assert.equal(ids.get("URDF/Xacro/expanded-limit-0.001").expected.coverageMethod, "robot");
  for (const c of all) {
    assert.ok(c.base.bytes.length && c.head.bytes.length, c.id);
    if (c.expected.measurement) assert.ok(c.expected.category && Number.isFinite(c.expected.measurement.value), c.id);
  }
});

test("the scorer never counts unresolved reports, skipped geometry or errors as correct absence", () => {
  const rows = [
    row(positive, report([one()])),
    row(negative, report()),
    row(negative, report([one()])),
    row(positive, report()),
    row(positive, report([{ category: "position_modified" }])),
    row(negative, report([{ category: "geometry_inconclusive" }])),
    row(positive, report([], [{ kind: "large_surface", differs: true }])),
    row(positive, report([one()], [{ kind: "not_compared", differs: true }])),
    { ...positive, outcome: "error" },
  ];
  assert.deepEqual(rows.map((r) => r.outcome), ["true_positive", "true_negative", "false_positive", "false_negative",
    "wrong_change", "inconclusive", "inconclusive", "inconclusive", "error"]);
  assert.deepEqual(rows.map(passes), [true, true, false, false, false, false, false, false, false]);
  const summary = summarize(rows);
  assert.equal(summary.falseNegativeRate, 1/6);
  assert.equal(summary.falsePositiveRate, 1/3);
  assert.equal(summary.inconclusiveRate, 3/9);
  assert.equal(summary.measurements.unmeasured, 4);
});

test("classification and measurement accuracy are separate gates", () => {
  for (const [evidence, status] of [
    [{ max_sample_mm: 0.02 }, "within_error"],
    [{ max_sample_mm: 0.01 }, "outside_error"],
    [{}, "unmeasured"],
    [{ surface_lower_mm: 0.0199, surface_upper_mm: 0.0202 }, "within_error"],
    [{ surface_lower_mm: 0.01, surface_upper_mm: 0.03 }, "wide_bounds"],
    [{ surface_lower_mm: 0.022, surface_upper_mm: 0.023 }, "invalid_bounds"],
  ]) {
    const scored = row(positive, report([one(evidence)]));
    assert.equal(scored.outcome, "true_positive");
    assert.equal(scored.measurement.status, status);
    assert.equal(passes(scored), status === "within_error");
  }
  const expected = { expected: { category: "property_changed", measurement: { kind: "property", field: "mass (kg)", value: 0.1, unit: "kg", errorLimit: 1e-9 } } };
  const change = { category: "property_changed", field: "mass (kg)", before: "1", after: "1.1" };
  assert.equal(judge(expected, report([change])).measurement.status, "within_error");
  assert.equal(judge(expected, report([{ ...change, field: "wrong" }])).outcome, "wrong_change");
  assert.equal(judge(expected, report([change, change])).outcome, "wrong_change");
});

test("diagnostic inputs run through the production comparison entry point", async () => {
  const test = cases().find((c) => c.id === "URDF/mass-0.00001");
  const { report } = await compare(test.base, test.head, () => { throw new Error("Unexpected CAD read"); }, test.settings);
  assert.equal(passes(row(test, report)), true);
});

// Once the controlled fixtures are qualified, the normal site test command
// must retain their classification and measurement acceptance. Do not replace
// errors or inconclusive comparisons with successful absence.
test("qualified controlled accuracy fixtures remain within acceptance limits", { timeout: 120_000 }, () => {
  const run = spawnSync(process.execPath, ["scripts/accuracy/run.mjs", "--gate"], {
    cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 110_000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
});


test("the JSON report records the threshold, precision and geometry libraries of the run", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "accuracy-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const installed = (name) => JSON.parse(readFileSync(new URL("../node_modules/" + name + "/package.json", import.meta.url))).version;
  const report = (...args) => {
    const file = join(folder, "report.json");
    const run = spawnSync(process.execPath, ["scripts/accuracy/run.mjs", "--json", file, ...args],
      { cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
    return JSON.parse(readFileSync(file, "utf8"));
  };
  const cad = report("--only", "STEP/move-0.5");
  assert.deepEqual(cad.threshold_mm, [0.001]);
  assert.deepEqual(cad.precision, ["standard"]);
  assert.deepEqual(cad.libraries, Object.fromEntries(["three", "three-mesh-bvh", "occt-import-js"].map((name) => [name, installed(name)])));
  const drawing = report("--only", "DXF/radius-0.02", "--tolerance", "0.15");
  assert.deepEqual(drawing.threshold_mm, [0.0001]);
  assert.deepEqual(drawing.precision, []);
  assert.deepEqual(Object.keys(drawing.libraries), ["three", "three-mesh-bvh"]);
});

test("known identity and before/after values are independently checked", () => {
  const fixture = { expected: {
    category: "property_changed", identity: "CIRCLE A", direction: { before: 5, after: 5.02 },
    measurement: { kind: "property", field: "radius (mm)", value: 0.02, errorLimit: 1e-9, unit: "mm" },
  } };
  const change = { category: "property_changed", field: "radius (mm)", name: "CIRCLE A", before: 5, after: 5.02 };
  for (const [actual, identity, direction] of [
    [change, "match", "match"],
    [{ ...change, name: "CIRCLE B" }, "mismatch", "match"],
    [{ ...change, before: 10, after: 9.98 }, "match", "mismatch"],
    [{ ...change, before: 5.02, after: 5 }, "match", "mismatch"],
  ]) {
    const scored = row(fixture, report([actual]));
    assert.equal(scored.outcome, "true_positive");
    assert.equal(scored.measurement.status, "within_error");
    assert.equal(scored.identity.status, identity);
    assert.equal(scored.direction.status, direction);
    assert.equal(passes(scored), identity === "match" && direction === "match");
  }
});

test("correct measurement or absence does not establish complete review coverage", () => {
  const partial = row(negative, { ...report([], [{ kind: "left_out", differs: false }]), coverage: { method: "drawing", state: "partial" } });
  assert.equal(partial.outcome, "true_negative");
  assert.equal(passes(partial), false);
  const uncertain = row(positive, { ...report([one()]), coverage: { method: "mesh", state: "inconclusive" } });
  assert.equal(uncertain.outcome, "true_positive");
  assert.equal(uncertain.measurement.status, "within_error");
  assert.equal(passes(uncertain), false);
  const limited = row(positive, { ...report([one()]), coverage: { method: "mesh", state: "limited" } });
  assert.equal(passes(limited), true);
  const summary = summarize([partial, uncertain, limited]);
  assert.deepEqual(summary.coverage, { limited: 1, partial: 1, inconclusive: 1, unreported: 0 });
  assert.equal(summary.measurements.within_error, 2);
});

test("missing or malformed browser coverage cannot satisfy the release gate", () => {
  const malformed = [undefined, null, {}, { method: "mesh", state: "unknown" },
    { method: "wrong", state: "limited" }, { state: "limited" }, { method: "mesh" }];
  const rows = malformed.flatMap(coverage => [
    row(negative, { ...report(), coverage }),
    row(positive, { ...report([one()]), coverage }),
  ]);
  assert.ok(rows.every(r => !passes(r)));
  assert.equal(summarize(rows).coverage.unreported, rows.length);
  assert.equal(rows[0].outcome, "true_negative");
  assert.equal(rows[1].measurement.status, "within_error");
  const expected = { expected: { ...negative.expected, coverageMethod: "robot" } };
  assert.equal(passes(row(expected, report())), false);
  assert.equal(passes(row(expected, { ...report(), coverage: { method: "robot", state: "limited" } })), true);
});

test("movement requires signed before/after centers, not just distance", () => {
  const moved = { expected: { category: "position_modified", identity: "part",
    direction: { before: [5,5,5], after: [5.5,5,5] },
    measurement: { kind: "movement", value: 0.5, errorLimit: 0.001, unit: "mm" } } };
  const scored = row(moved, report([{ category: "position_modified", name: "part", before: [5,5,5], after: [4.5,5,5], evidence: { centroid_moved_mm: 0.5 } }]));
  assert.equal(scored.measurement.status, "within_error");
  assert.equal(scored.direction.status, "mismatch");
  assert.equal(passes(scored), false);
});

test("a pair that cannot be answered in full passes only when that is said", () => {
  const all = limits();
  assert.equal(new Set([...cases(), ...all].map((c) => c.id)).size, cases().length + all.length);
  const silent = { ...report(), coverage: { method: "mesh", state: "limited" } };
  const differs = { ...report([], [{ differs: true }]), coverage: { method: "mesh", state: "partial" } };
  const disclosed = { result: "disclosed", changes: [] };
  assert.equal(judgeLimit(disclosed, silent), "reassured");
  assert.equal(judgeLimit(disclosed, differs), "disclosed");
  assert.equal(judgeLimit(disclosed, { ...differs, coverage: silent.coverage }), "failed");
  const refused = { result: "refused", message: /cut off/ };
  assert.equal(judgeLimit(refused, silent), "reassured");
  assert.equal(judgeLimit(refused, undefined, "The file is cut off."), "refused");
  assert.equal(judgeLimit(refused, undefined, "Out of memory."), "error");
  assert.equal(judgeLimit(disclosed, undefined, "The file is cut off."), "error");
  // A change that was measured has to stay, and an uncertified number is one without narrow bounds.
  const open = { result: "uncertified", changes: ["geometry_modified"], truth: 5, within: 0.001 };
  const found = (evidence) => report([one(evidence)]);
  assert.equal(judgeLimit(open, found({ max_sample_mm: 5, surface_lower_mm: 5, surface_upper_mm: 9 })), "uncertified");
  assert.equal(judgeLimit(open, found({ max_sample_mm: 5, surface_lower_mm: 5, surface_upper_mm: 5 })), "failed");
  assert.equal(judgeLimit(open, found({ max_sample_mm: 4 })), "failed");
  assert.equal(judgeLimit(open, differs), "failed");
});

test("a companion category is accepted only where the case names it", () => {
  const added = [{ category: "added", name: "pin" }, { category: "quantity_changed", name: "pin" }];
  const expected = { category: "added", measurement: null, identity: "pin" };
  assert.equal(judge({ expected }, report(added)).outcome, "wrong_change");
  const fixture = { expected: { ...expected, also: "quantity_changed" } };
  assert.equal(judge(fixture, report(added)).outcome, "true_positive");
  assert.equal(judge(fixture, report(added.slice(0, 1))).outcome, "wrong_change");
  assert.equal(judge(fixture, report([added[0], { ...added[1], name: "nut" }])).outcome, "wrong_change");
});
