import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), "review-env-"));
  try {
    const obj = height => `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`;
    const [before, large, small] = ["before.obj", "large.obj", "small.obj"].map(name => join(dir, name));
    for (const [file, height] of [[before, 20], [large, 24], [small, 20.1]]) writeFileSync(file, obj(height));
    const env = { ...process.env };
    for (const key of ["COMPAIR_UNIT", "COMPAIR_BASE_UNIT", "COMPAIR_HEAD_UNIT", "COMPAIR_THRESHOLD",
      "DATUM_UNIT", "DATUM_BASE_UNIT", "DATUM_HEAD_UNIT", "DATUM_THRESHOLD"]) delete env[key];
    delete env.FAIL_ON;
    let next = 0;
    run((settings, head = large) => {
      const output = join(dir, ++next + ".json");
      const result = spawnSync(process.execPath, ["--no-warnings", "scripts/review.mjs", before, head, "before.obj", "after.obj", output],
        { env: { ...env, ...settings }, encoding: "utf8" });
      assert.ifError(result.error);
      const bytes = existsSync(output) ? readFileSync(output, "utf8") : undefined;
      return { status: result.status, stderr: result.stderr, bytes, report: bytes && JSON.parse(bytes) };
    }, small);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("legacy input units preserve physical distances and small deformations", () => fixture((run, small) => {
  for (const head of [undefined, small]) {
    const old = run({ DATUM_UNIT: "in" }, head);
    const current = run({ COMPAIR_UNIT: "in" }, head);
    assert.equal(old.status, 0);
    assert.equal(current.status, 0);
    assert.equal(old.bytes, current.bytes);
    assert.equal(old.report.changes.length, 1);
    const expected = head ? 2.54 : 101.6;
    assert.ok(Math.abs(old.report.changes[0].evidence.max_sample_mm - expected) < 0.001);
  }
  const unchangedDefaults = run({});
  assert.equal(unchangedDefaults.status, 0);
  assert.equal(unchangedDefaults.report.changes[0].evidence.max_sample_mm, 4);
  assert.equal(run({}, small).report.changes.length, 1);
}));

test("legacy per-side and threshold settings remain equivalent to current names", () => fixture(run => {
  const legacy = run({ DATUM_UNIT: "cm", DATUM_BASE_UNIT: "in", DATUM_HEAD_UNIT: "m", DATUM_THRESHOLD: "0.2" });
  const current = run({ COMPAIR_UNIT: "cm", COMPAIR_BASE_UNIT: "in", COMPAIR_HEAD_UNIT: "m", COMPAIR_THRESHOLD: "0.2" });
  assert.equal(legacy.status, 0);
  assert.equal(current.status, 0);
  assert.equal(legacy.bytes, current.bytes);
  assert.equal(legacy.report.threshold_mm, 0.2);
}));

test("current values win per setting and empty values fall back", () => fixture(run => {
  const expected = { COMPAIR_UNIT: "in", COMPAIR_BASE_UNIT: "cm", COMPAIR_HEAD_UNIT: "mm", COMPAIR_THRESHOLD: "0.2" };
  const overrides = run({ ...expected, DATUM_UNIT: "invalid", DATUM_BASE_UNIT: "invalid", DATUM_HEAD_UNIT: "invalid", DATUM_THRESHOLD: "invalid" });
  const current = run(expected);
  assert.equal(overrides.status, 0);
  assert.equal(overrides.bytes, current.bytes);
  const mixed = run({ COMPAIR_UNIT: "in", DATUM_BASE_UNIT: "cm", COMPAIR_HEAD_UNIT: "", DATUM_HEAD_UNIT: "mm", COMPAIR_THRESHOLD: "", DATUM_THRESHOLD: "0.2" });
  assert.equal(mixed.status, 0);
  assert.equal(mixed.bytes, current.bytes);
  assert.equal(run({ COMPAIR_UNIT: "", DATUM_UNIT: "in" }).bytes, run({ COMPAIR_UNIT: "in" }).bytes);
}));

test("invalid selected legacy or current values fail before writing a report", () => fixture(run => {
  for (const env of [{ DATUM_UNIT: "feet" }, { DATUM_THRESHOLD: "NaN" }, { DATUM_THRESHOLD: "0" },
    { COMPAIR_UNIT: "feet", DATUM_UNIT: "in" }, { COMPAIR_THRESHOLD: "Infinity", DATUM_THRESHOLD: "0.2" }]) {
    const result = run(env);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Choose valid units and a surface threshold/);
    assert.equal(result.bytes, undefined);
  }
}));
