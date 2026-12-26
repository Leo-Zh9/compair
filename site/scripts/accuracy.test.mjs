import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../src/formats/compare.ts";
import { cases } from "./accuracy/cases.mjs";
import { judge, passes, summarize } from "./accuracy/measure.mjs";

const report = (changes = [], remarks = []) => ({ changes, remarks });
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
