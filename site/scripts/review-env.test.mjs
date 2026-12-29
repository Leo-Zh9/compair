import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "review-env-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const [base, head] = [20, 24].map((height) => {
  const path = join(dir, height + ".obj");
  writeFileSync(path, `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`);
  return path;
});
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "FAIL_ON" && !key.startsWith("COMPAIR_")));

function review(settings) {
  const output = join(dir, "report.json");
  rmSync(output, { force: true });
  const { status, stderr } = spawnSync(process.execPath,
    ["--no-warnings", "scripts/review.mjs", base, head, "base.obj", "head.obj", output], { env: { ...clean, ...settings }, encoding: "utf8" });
  return { status, stderr, report: existsSync(output) ? JSON.parse(readFileSync(output, "utf8")) : null };
}

test("the unit setting changes the measured size", () => {
  const size = (settings) => review(settings).report.changes[0].evidence.max_sample_mm;
  assert.equal(size({}), 4);
  assert.ok(Math.abs(size({ COMPAIR_UNIT: "in" }) - 101.6) < 0.001);
});

test("the unit of one side comes before the shared one", () => {
  const sides = review({ COMPAIR_BASE_UNIT: "in", COMPAIR_HEAD_UNIT: "cm", COMPAIR_THRESHOLD: "0.2" });
  assert.equal(sides.report.threshold_mm, 0.2);
  assert.deepEqual(review({ COMPAIR_UNIT: "m", COMPAIR_BASE_UNIT: "in", COMPAIR_HEAD_UNIT: "cm", COMPAIR_THRESHOLD: "0.2" }), sides);
  assert.deepEqual(review({ COMPAIR_UNIT: "in", COMPAIR_BASE_UNIT: "", COMPAIR_HEAD_UNIT: "cm", COMPAIR_THRESHOLD: "0.2" }), sides);
});

test("a wrong setting stops the review", () => {
  for (const settings of [{ COMPAIR_UNIT: "feet" }, { COMPAIR_THRESHOLD: "0" }]) {
    const { status, stderr, report } = review(settings);
    assert.equal(status, 2);
    assert.match(stderr, /Choose valid units and a surface threshold/);
    assert.equal(report, null);
  }
});
